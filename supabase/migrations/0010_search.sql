-- 0010 — search, export and child-table import (Day 6).
--
--   1. sample_search: one row per sample with the flags and alternate IDs the
--      list page filters on. security_invoker, so the caller's RLS applies
--      exactly as on `sample`: pending and anon see nothing.
--   2. Indexes for the common filters.
--   3. import_age_readings() and import_extra_samples(): the same contract as
--      import_samples() (0008). Security invoker, all or nothing, one batch
--      note whose id lands in audit_log.change_note, per-row errors. A row
--      whose STSSN isn't a sample is an error, and so is one that is an
--      alternate ID (naming the STSSN to use).

-- ------------------------------------------------------- 1. sample_search
create or replace view sample_search
with (security_invoker = true)
as
select
  s.stssn, s.species, s.gamm_id, s.strand_date, s.strand_scl, s.strand_ccl,
  s.strand_scw, s.sex, s.state, s.decomposition, s.collaborator,
  s.processed_bone, s.rings_consensus, s.annulus_consensus, s.humerus_diameter,
  exists (select 1 from age_reading r where r.stssn = s.stssn)       as has_reading,
  exists (select 1 from consensus_image i where i.of_stssn = s.stssn) as has_images,
  -- Space-separated, so an ilike on it matches any one alternate ID.
  coalesce((select string_agg(a.other_id, ' ' order by a.other_id)
              from alt_id a where a.stssn = s.stssn), '')            as alt_ids
from sample s;

comment on view sample_search is
  'Sample list with has_reading, has_images and alt_ids. security_invoker: RLS of the underlying tables applies.';

-- Supabase's default privileges grant new views to anon. Nothing is ever
-- granted to anon (0003), and RLS would return no rows anyway.
revoke all on sample_search from anon, public;
grant select on sample_search to authenticated;

-- ---------------------------------------------------------- 2. indexes
create index if not exists sample_species_idx     on sample (species);
create index if not exists sample_state_idx       on sample (state);
create index if not exists sample_strand_date_idx on sample (strand_date);
create index if not exists alt_id_other_id_idx    on alt_id (other_id);

-- ------------------------------------------------ 3a. shared row checks
-- The STSSN a child row points at, or an error message. Security invoker:
-- the caller can only find samples they can read.
create or replace function import_resolve_stssn(raw text)
returns table (stssn text, message text)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  id    text := nullif(btrim(raw), '');
  owner text;
begin
  if id is null then
    return query select null::text, 'STSSN is required.';
    return;
  end if;
  if exists (select 1 from sample s where s.stssn = id) then
    return query select id, null::text;
    return;
  end if;
  select a.stssn into owner from alt_id a where a.other_id = id limit 1;
  if owner is not null then
    return query select null::text, format('This is an alternate ID of %s. Use %s.', owner, owner);
  else
    return query select null::text, 'No sample with this STSSN. Import or add the sample first.';
  end if;
end;
$$;

-- ------------------------------------------------ 3b. import_age_readings
-- rows: [{ _row, stssn, reader, rings, annulus, note }]
--   reader  the reader's email or full name, matched to an account. Blank =
--           the person importing. One reading per reader per sample (the
--           primary key): an existing one is an error unless update_existing.
--   note    optional text, saved as a note on the sample and linked.
create or replace function import_age_readings(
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
  allowed  constant text[] := array['stssn', 'reader', 'rings', 'annulus', 'note'];
  r         jsonb;
  idx       integer := 0;
  line      integer;
  k         text;
  id        text;
  msg       text;
  reader    text;
  reader_id uuid;
  hits      integer;
  v_rings   integer;
  v_annulus double precision;
  v_note    text;
  v_note_id integer;
  seen      text[] := '{}';
  existing  boolean;
  row_ok    boolean;
  errors    jsonb := '[]'::jsonb;
  added     integer := 0;
  updated   integer := 0;
  batch     integer;
  committed boolean := false;
  err_state text;
  err_msg   text;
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
            format('CSV import of %s age readings%s.', jsonb_array_length(rows),
                   coalesce(' from ' || left(file_name, 200), '')),
            now(), auth.uid())
    returning note.note_id into batch;
    perform set_config('ramirezdb.import_batch', batch::text, true);

    for r in select value from jsonb_array_elements(rows) loop
      idx := idx + 1;
      line := case when jsonb_typeof(r -> '_row') = 'number'
                   then (r ->> '_row')::numeric::integer else idx end;
      if jsonb_typeof(r) <> 'object' then
        errors := errors || jsonb_build_object('row', line, 'message', 'Not an object.');
        continue;
      end if;

      row_ok := true;
      for k in select jsonb_object_keys(r) loop
        if k <> '_row' and not k = any(allowed) then
          errors := errors || jsonb_build_object('row', line, 'column', k, 'message', 'Unknown column.');
          row_ok := false;
        end if;
      end loop;

      select x.stssn, x.message into id, msg from import_resolve_stssn(r ->> 'stssn') x;
      if id is null then
        errors := errors || jsonb_strip_nulls(jsonb_build_object('row', line,
          'stssn', nullif(btrim(r ->> 'stssn'), ''), 'column', 'stssn', 'message', msg));
        continue;
      end if;

      -- Reader: blank = the caller; otherwise exactly one account by email
      -- or full name (case-insensitive).
      reader := nullif(btrim(r ->> 'reader'), '');
      if reader is null then
        reader_id := auth.uid();
      else
        select count(*), min(p.id::text)::uuid into hits, reader_id
          from profiles p
         where lower(p.email) = lower(reader) or lower(btrim(p.full_name)) = lower(reader);
        if hits = 0 then
          errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'reader',
            'message', 'No account with this email or name. The reader needs an account first.');
          continue;
        elsif hits > 1 then
          errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'reader',
            'message', 'More than one account has this name. Use the reader''s email.');
          continue;
        end if;
      end if;
      if reader_id is null then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'reader',
          'message', 'Sign in to import.');
        continue;
      end if;

      if (id || '|' || reader_id::text) = any(seen) then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'reader',
          'message', 'This reader has more than one reading for this sample in the file.');
        continue;
      end if;
      seen := seen || (id || '|' || reader_id::text);

      -- Numbers. The page checks these too; this is the backstop.
      begin
        v_rings := (r ->> 'rings')::numeric;
        if v_rings is null or v_rings < 0 or (r ->> 'rings')::numeric <> v_rings then raise exception 'x'; end if;
      exception when others then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'rings',
          'message', 'Rings must be a whole number, 0 or more.');
        row_ok := false;
      end;
      begin
        v_annulus := (r ->> 'annulus')::double precision;
        if v_annulus is null or v_annulus < 0 then raise exception 'x'; end if;
      exception when others then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'annulus',
          'message', 'Annulus must be a number, 0 or more.');
        row_ok := false;
      end;
      if not row_ok then continue; end if;

      existing := exists (select 1 from age_reading a where a.stssn = id and a.user_id = reader_id);
      if existing and not update_existing then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'reader',
          'message', 'This reader already has a reading for this sample. Tick "Update existing" to overwrite it.');
        continue;
      end if;

      begin
        v_note := nullif(btrim(r ->> 'note'), '');
        v_note_id := null;
        if v_note is not null then
          insert into note (note_type, contents, date, left_by, for_sample)
          values ('Age reading', v_note, now(), auth.uid(), id)
          returning note.note_id into v_note_id;
        end if;

        if existing then
          update age_reading a
             set rings = v_rings, annulus = v_annulus, note = coalesce(v_note_id, a.note)
           where a.stssn = id and a.user_id = reader_id;
          if not found then
            raise exception 'You do not have permission to update this reading.' using errcode = '42501';
          end if;
          updated := updated + 1;
        else
          insert into age_reading (stssn, user_id, rings, annulus, note)
          values (id, reader_id, v_rings, v_annulus, v_note_id);
          added := added + 1;
        end if;
      exception when others then
        get stacked diagnostics err_state = returned_sqlstate, err_msg = message_text;
        errors := errors || jsonb_build_object('row', line, 'stssn', id,
          'message', err_msg, 'code', err_state);
      end;
    end loop;

    if dry_run or jsonb_array_length(errors) > 0 then
      raise exception 'rollback' using errcode = 'RZ001';
    end if;

    update note
       set contents = format('CSV import of age readings%s: %s added, %s updated.',
                             coalesce(' from ' || left(file_name, 200), ''), added, updated)
     where note.note_id = batch;
    perform set_config('ramirezdb.import_batch', '', true);
    committed := true;
  exception
    when sqlstate 'RZ001' then committed := false;
  end;

  return jsonb_build_object(
    'ok', jsonb_array_length(errors) = 0, 'dry_run', dry_run, 'committed', committed,
    'batch', case when committed then batch end,
    'added', added, 'updated', updated, 'total', jsonb_array_length(rows),
    'errors', errors);
end;
$$;

-- ----------------------------------------------- 3c. import_extra_samples
-- rows: [{ _row, stssn, sample_type, location, side, processed }]
-- extra_sample has no natural key, so every row is an insert. A row that
-- matches one already stored (same STSSN, type, location and side), or
-- another row in the file, is an error: re-importing a sheet never doubles it.
create or replace function import_extra_samples(
  rows      jsonb,
  dry_run   boolean default true,
  file_name text    default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  max_rows constant integer := 2000;
  allowed  constant text[] := array['stssn', 'sample_type', 'location', 'side', 'processed'];
  r         jsonb;
  idx       integer := 0;
  line      integer;
  k         text;
  id        text;
  msg       text;
  v_type    text;
  v_loc     text;
  v_side    text;
  v_proc    text;
  sig       text;
  seen      text[] := '{}';
  row_ok    boolean;
  errors    jsonb := '[]'::jsonb;
  added     integer := 0;
  batch     integer;
  committed boolean := false;
  err_state text;
  err_msg   text;
begin
  if rows is null or jsonb_typeof(rows) <> 'array' then
    raise exception 'rows must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) = 0 then
    raise exception 'There are no rows to import.' using errcode = '22023';
  end if;
  if jsonb_array_length(rows) > max_rows then
    raise exception 'At most % extra samples per import. Split the file into smaller batches.', max_rows
      using errcode = '22023';
  end if;

  begin
    insert into note (note_type, contents, date, left_by)
    values ('Import batch',
            format('CSV import of %s extra samples%s.', jsonb_array_length(rows),
                   coalesce(' from ' || left(file_name, 200), '')),
            now(), auth.uid())
    returning note_id into batch;
    perform set_config('ramirezdb.import_batch', batch::text, true);

    for r in select value from jsonb_array_elements(rows) loop
      idx := idx + 1;
      line := case when jsonb_typeof(r -> '_row') = 'number'
                   then (r ->> '_row')::numeric::integer else idx end;
      if jsonb_typeof(r) <> 'object' then
        errors := errors || jsonb_build_object('row', line, 'message', 'Not an object.');
        continue;
      end if;

      row_ok := true;
      for k in select jsonb_object_keys(r) loop
        if k <> '_row' and not k = any(allowed) then
          errors := errors || jsonb_build_object('row', line, 'column', k, 'message', 'Unknown column.');
          row_ok := false;
        end if;
      end loop;

      select x.stssn, x.message into id, msg from import_resolve_stssn(r ->> 'stssn') x;
      if id is null then
        errors := errors || jsonb_strip_nulls(jsonb_build_object('row', line,
          'stssn', nullif(btrim(r ->> 'stssn'), ''), 'column', 'stssn', 'message', msg));
        continue;
      end if;

      v_type := nullif(btrim(r ->> 'sample_type'), '');
      v_loc  := nullif(btrim(r ->> 'location'), '');
      v_side := nullif(btrim(r ->> 'side'), '');
      v_proc := coalesce(lower(btrim(r ->> 'processed')), '');
      if v_type is null then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'sample_type',
          'message', 'Sample type is required.');
        row_ok := false;
      end if;
      if v_loc is null then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'location',
          'message', 'Location is required.');
        row_ok := false;
      end if;
      if v_proc not in ('', 'y', 'n') then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'processed',
          'message', 'Processed must be y, n or blank.');
        row_ok := false;
      end if;
      if not row_ok then continue; end if;

      sig := lower(concat_ws('|', id, v_type, v_loc, coalesce(v_side, '')));
      if sig = any(seen) then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'location',
          'message', 'The same extra sample appears more than once in the file.');
        continue;
      end if;
      seen := seen || sig;
      if exists (select 1 from extra_sample e
                  where e.stssn = id and lower(e.sample_type) = lower(v_type)
                    and lower(e.location) = lower(v_loc)
                    and lower(coalesce(e.side, '')) = lower(coalesce(v_side, ''))) then
        errors := errors || jsonb_build_object('row', line, 'stssn', id, 'column', 'location',
          'message', 'This extra sample is already recorded for this STSSN.');
        continue;
      end if;

      begin
        insert into extra_sample (sample_type, location, processed, side, stssn)
        values (v_type, v_loc, v_proc, v_side, id);
        added := added + 1;
      exception when others then
        get stacked diagnostics err_state = returned_sqlstate, err_msg = message_text;
        if err_state = '22001' then err_msg := 'Too long: type, location and side are at most 45 characters.'; end if;
        errors := errors || jsonb_build_object('row', line, 'stssn', id,
          'message', err_msg, 'code', err_state);
      end;
    end loop;

    if dry_run or jsonb_array_length(errors) > 0 then
      raise exception 'rollback' using errcode = 'RZ001';
    end if;

    update note
       set contents = format('CSV import of extra samples%s: %s added.',
                             coalesce(' from ' || left(file_name, 200), ''), added)
     where note_id = batch;
    perform set_config('ramirezdb.import_batch', '', true);
    committed := true;
  exception
    when sqlstate 'RZ001' then committed := false;
  end;

  return jsonb_build_object(
    'ok', jsonb_array_length(errors) = 0, 'dry_run', dry_run, 'committed', committed,
    'batch', case when committed then batch end,
    'added', added, 'updated', 0, 'total', jsonb_array_length(rows),
    'errors', errors);
end;
$$;

-- ---------------------------------------------------- 4. execute grants
-- Same rule as 0007 and 0008: nothing for anon.
-- import_resolve_stssn is called by the two imports, which run as the caller,
-- so the caller needs execute. It is security invoker: it finds only samples
-- the caller can already read.
revoke execute on function import_resolve_stssn(text) from public, anon;
grant  execute on function import_resolve_stssn(text) to authenticated;
revoke execute on function import_age_readings(jsonb, boolean, boolean, text) from public, anon;
revoke execute on function import_extra_samples(jsonb, boolean, text) from public, anon;
grant  execute on function import_age_readings(jsonb, boolean, boolean, text) to authenticated;
grant  execute on function import_extra_samples(jsonb, boolean, text) to authenticated;
