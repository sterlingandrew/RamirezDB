-- 0012 — CSV round trip: everything about a sample exports, and imports back.
--
--   1. sample_search gains the columns the export needs: who entered the
--      sample, its alternate IDs and its image links and folders as
--      "; "-separated lists. (alt_ids stays space-separated for the search
--      box; one alternate ID contains spaces, so the export can't use it.)
--   2. import_samples() (0009) is replaced with the same signature, so its
--      grants stand. Changes:
--        * alt_ids is an accepted key: "; "-separated alternate IDs (the
--          other.id column). Each one not already on the sample is added;
--          nothing is ever removed. An ID that is also on another sample is
--          allowed, as in the legacy data (four such pairs).
--        * raw_image and image_folder may hold several "; "-separated links,
--          as the export writes them for a sample with several images. The
--          n-th folder goes with the n-th link; a single folder goes with all.
--        * The result gains `alt_ids`, the number added, and the batch note
--          mentions them.

-- ------------------------------------------------------- 1. sample_search
-- Columns are only added at the end, so create or replace is enough.
create or replace view sample_search
with (security_invoker = true)
as
select
  s.stssn, s.species, s.gamm_id, s.strand_date, s.strand_scl, s.strand_ccl,
  s.strand_scw, s.sex, s.state, s.decomposition, s.collaborator,
  s.processed_bone, s.rings_consensus, s.annulus_consensus, s.humerus_diameter,
  exists (select 1 from age_reading r where r.stssn = s.stssn)       as has_reading,
  exists (select 1 from consensus_image i where i.of_stssn = s.stssn) as has_images,
  coalesce((select string_agg(a.other_id, ' ' order by a.other_id)
              from alt_id a where a.stssn = s.stssn), '')            as alt_ids,
  (select p.full_name from profiles p where p.id = s.entered_by)     as entered_by_name,
  coalesce((select string_agg(a.other_id, '; ' order by a.other_id)
              from alt_id a where a.stssn = s.stssn), '')            as alt_id_list,
  -- Only images with a Dropbox link: an image uploaded on the sample page
  -- has no link, so a CSV can't carry it.
  coalesce((select string_agg(i.source_link, '; ' order by i.image_id)
              from consensus_image i
             where i.of_stssn = s.stssn and i.source_link is not null), '') as image_links,
  coalesce((select string_agg(i.image_folder, '; ' order by i.image_id)
              from consensus_image i
             where i.of_stssn = s.stssn and i.source_link is not null
               and i.image_folder <> ''), '')                        as image_folders
from sample s;

revoke all on sample_search from anon, public;
grant select on sample_search to authenticated;

-- ------------------------------------------------------ 2. import_samples
create or replace function import_samples(
  rows            jsonb,
  dry_run         boolean default true,
  update_existing boolean default false,
  file_name       text    default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  max_rows constant integer := 1000;
  allowed  constant text[] := array[
    'stssn', 'species', 'gamm_id', 'strand_date', 'strand_scl', 'strand_ccl',
    'strand_scw', 'sex', 'state', 'decomposition', 'collaborator',
    'processed_bone', 'rings_consensus', 'annulus_consensus', 'humerus_diameter',
    'image_folder', 'raw_image', 'alt_ids'];

  r          jsonb;
  clean      jsonb;
  idx        integer := 0;
  line       integer;
  k          text;
  id         text;
  seen       text[] := '{}';
  existing   boolean;
  row_ok     boolean;
  set_cols   text[];
  rec        sample;
  links      text[];
  folders    text[];
  alts       text[];
  alt        text;
  n          integer;
  img_link   text;
  img_folder text;
  img_owner  text;
  img_path   text;
  row_images integer;
  row_alts   integer;
  copies     jsonb := '[]'::jsonb;
  row_copies jsonb;
  images     integer := 0;
  alt_added  integer := 0;
  errors     jsonb := '[]'::jsonb;
  added      integer := 0;
  updated    integer := 0;
  batch      integer;
  committed  boolean := false;
  err_col    text;
  err_con    text;
  err_state  text;
  err_msg    text;
begin
  if rows is null or jsonb_typeof(rows) <> 'array' then
    raise exception 'rows must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) = 0 then
    raise exception 'There are no rows to import.' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) > max_rows then
    raise exception 'At most % rows per import. Split the file into smaller batches.', max_rows
      using errcode = '22023';
  end if;

  begin
    insert into note (note_type, contents, date, left_by)
    values ('Import batch',
            format('CSV import of %s rows%s.', jsonb_array_length(rows),
                   coalesce(' from ' || left(file_name, 200), '')),
            now(), auth.uid())
    returning note_id into batch;

    perform set_config('ramirezdb.import_batch', batch::text, true);

    for r in select value from jsonb_array_elements(rows) loop
      idx := idx + 1;
      line := case when jsonb_typeof(r -> '_row') = 'number'
                   then (r ->> '_row')::numeric::integer else idx end;
      id := null;

      if jsonb_typeof(r) <> 'object' then
        errors := errors || jsonb_build_object('row', line, 'message', 'Not an object.');
        continue;
      end if;

      row_ok := true;
      for k in select jsonb_object_keys(r) loop
        if k <> '_row' and not k = any(allowed) then
          errors := errors || jsonb_build_object('row', line, 'column', k,
                                                 'message', 'Unknown column.');
          row_ok := false;
        end if;
      end loop;

      id := nullif(btrim(r ->> 'stssn'), '');
      if id is null then
        errors := errors || jsonb_build_object('row', line, 'column', 'stssn',
                                               'message', 'STSSN is required.');
        continue;
      end if;
      if id = any(seen) then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'stssn',
                                               'message', 'This STSSN appears more than once in the file.');
        continue;
      end if;
      seen := seen || id;
      if not row_ok then continue; end if;

      select coalesce(jsonb_object_agg(key,
               case
                 when jsonb_typeof(value) = 'string' and btrim(value #>> '{}') = '' then 'null'::jsonb
                 when key in ('species', 'sex') and jsonb_typeof(value) = 'string'
                   then to_jsonb(lower(btrim(value #>> '{}')))
                 when key = 'state' and jsonb_typeof(value) = 'string'
                   then to_jsonb(upper(btrim(value #>> '{}')))
                 when jsonb_typeof(value) = 'string' then to_jsonb(btrim(value #>> '{}'))
                 else value
               end), '{}'::jsonb)
        into clean
        from jsonb_each(r)
       where key <> '_row';
      clean := clean || jsonb_build_object('stssn', id);

      -- Image links go to consensus_image and alternate IDs to alt_id, not
      -- sample. Each may be a "; "-separated list.
      select coalesce(array_agg(btrim(x) order by o), '{}') into links
        from unnest(string_to_array(clean ->> 'raw_image', ';')) with ordinality as t(x, o)
       where btrim(x) <> '';
      select coalesce(array_agg(btrim(x) order by o), '{}') into folders
        from unnest(string_to_array(clean ->> 'image_folder', ';')) with ordinality as t(x, o)
       where btrim(x) <> '';
      select coalesce(array_agg(distinct btrim(x)), '{}') into alts
        from unnest(string_to_array(clean ->> 'alt_ids', ';')) as t(x)
       where btrim(x) <> '';
      clean := clean - 'raw_image' - 'image_folder' - 'alt_ids';

      existing := exists (select 1 from sample where stssn = id);
      if existing and not update_existing then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'stssn',
          'message', 'A sample with this STSSN already exists. Tick "Update existing samples" to overwrite it.');
        continue;
      end if;

      begin
        if existing then
          select array_agg(key) into set_cols
            from jsonb_each(clean)
           where key <> 'stssn' and jsonb_typeof(value) <> 'null';

          if set_cols is not null then
            execute format(
              'update sample s set (%s) = (select %s from jsonb_populate_record(null::sample, $1) x) where s.stssn = $2',
              (select string_agg(format('%I', c), ', ') from unnest(set_cols) c),
              (select string_agg(format('x.%I', c), ', ') from unnest(set_cols) c))
            using clean, id;
            if not found then
              raise exception 'You do not have permission to update this sample.'
                using errcode = '42501';
            end if;
          end if;
        else
          rec := jsonb_populate_record(null::sample, clean);
          rec.species    := coalesce(rec.species, 'u');
          rec.sex        := coalesce(rec.sex, 'u');
          rec.entered_by := auth.uid();
          insert into sample values (rec.*);
        end if;

        -- Alternate IDs: add the ones the sample doesn't have yet.
        row_alts := 0;
        foreach alt in array alts loop
          if length(alt) > 45 then
            raise exception 'Alternate ID "%" is longer than 45 characters.', alt
              using errcode = '22001', column = 'alt_ids';
          end if;
          if alt <> id and not exists (select 1 from alt_id a where a.stssn = id and a.other_id = alt) then
            insert into alt_id (other_id, stssn) values (alt, id);
            row_alts := row_alts + 1;
          end if;
        end loop;

        -- Consensus images, one per link. The same link on the same sample is
        -- already there and is skipped; on another sample it is an error,
        -- because a link belongs to exactly one turtle. Dropbox links to one
        -- file differ only after the "?" (dl=, raw=, st=), so those compare
        -- on the part before it.
        row_images := 0;
        row_copies := '[]'::jsonb;
        for n in 1 .. coalesce(array_length(links, 1), 0) loop
          img_link   := links[n];
          img_folder := case when array_length(folders, 1) = 1 then folders[1] else folders[n] end;
          img_owner  := null;
          select of_stssn into img_owner from consensus_image
           where coalesce(source_link, raw_image) = img_link
              or (img_link ~* '^https://(www\.)?dropbox\.com/'
                  and lower(split_part(coalesce(source_link, raw_image), '?', 1))
                      = lower(split_part(img_link, '?', 1)))
           order by (of_stssn = id) desc
           limit 1;
          if img_owner is null then
            img_path := regexp_replace(id, '[^A-Za-z0-9._-]+', '_', 'g') || '/' || batch
                        || case when n > 1 then '_' || n else '' end || '-'
                        || regexp_replace(
                             coalesce(nullif(regexp_replace(img_link, '^https?://[^?]*/([^/?]+)(\?.*)?$', '\1'), img_link), 'image.jpg'),
                             '[^A-Za-z0-9._-]+', '_', 'g');
            insert into consensus_image (image_folder, raw_image, source_link, of_stssn)
            values (coalesce(img_folder, ''), img_path, img_link, id);
            row_copies := row_copies || jsonb_build_object('row', line, 'stssn', id, 'path', img_path, 'link', img_link);
            row_images := row_images + 1;
          elsif img_owner <> id then
            raise exception 'This image link is already on sample %.', img_owner
              using errcode = '23505', column = 'raw_image';
          end if;
        end loop;

        -- Counted only once the whole row has gone in.
        if existing then updated := updated + 1; else added := added + 1; end if;
        images    := images + row_images;
        alt_added := alt_added + row_alts;
        copies    := copies || row_copies;
      exception when others then
        get stacked diagnostics err_state = returned_sqlstate,
                                err_msg   = message_text,
                                err_col   = column_name,
                                err_con   = constraint_name;
        err_col := coalesce(nullif(err_col, ''),
          case err_con
            when 'sample_species_check' then 'species'
            when 'sample_sex_check'     then 'sex'
            when 'sample_pkey'          then 'stssn'
            when 'consensus_image_raw_image_key' then 'raw_image'
          end);
        if err_state = '23514' and err_con = 'sample_species_check' then
          err_msg := 'Species must be one of cc, cm, dc, ei, lk, u.';
        elsif err_state = '23514' and err_con = 'sample_sex_check' then
          err_msg := 'Sex must be f, m or u.';
        elsif err_state = '23505' and err_con = 'sample_pkey' then
          err_msg := 'A sample with this STSSN already exists.';
        elsif err_state = '23505' and err_con = 'consensus_image_raw_image_key' then
          err_msg := 'This image link is already on another sample.';
        end if;
        errors := errors || jsonb_strip_nulls(jsonb_build_object(
          'row', line, 'stssn', id, 'column', err_col,
          'message', err_msg, 'code', err_state));
      end;
    end loop;

    if dry_run or jsonb_array_length(errors) > 0 then
      raise exception 'rollback' using errcode = 'RZ001';
    end if;

    update note
       set contents = format('CSV import%s: %s added, %s updated.',
                             coalesce(' of ' || left(file_name, 200), ''), added, updated)
                  || case when images > 0 then format(' %s image links added.', images) else '' end
                  || case when alt_added > 0 then format(' %s alternate IDs added.', alt_added) else '' end
     where note_id = batch;

    perform set_config('ramirezdb.import_batch', '', true);
    committed := true;
  exception
    when sqlstate 'RZ001' then
      committed := false;
  end;

  return jsonb_build_object(
    'ok',        jsonb_array_length(errors) = 0,
    'dry_run',   dry_run,
    'committed', committed,
    'batch',     case when committed then batch end,
    'added',     added,
    'updated',   updated,
    'images',    images,
    'alt_ids',   alt_added,
    'copies',    case when committed then copies else '[]'::jsonb end,
    'total',     jsonb_array_length(rows),
    'errors',    errors);
end;
$$;

revoke execute on function import_samples(jsonb, boolean, boolean, text) from public, anon;
grant  execute on function import_samples(jsonb, boolean, boolean, text) to authenticated;
