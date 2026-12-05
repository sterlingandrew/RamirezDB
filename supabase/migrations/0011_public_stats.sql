-- 0011 — public statistics (Day 7).
--
-- The only thing a guest (anon) may call. Everything it returns was approved
-- by the lab on Oct 10 (docs/roles.md):
--   * the total number of samples,
--   * per species: the number of samples, and the straight carapace length
--     (SCL) distribution in 5 cm bins.
-- Nothing about place (state, location), people (collaborator, reader), dates
-- or IDs, at any granularity.
--
-- Small-cell suppression: any count under 5 (a species total or a bin) is
-- returned as null with "suppressed": true, and the page shows "<5", so a
-- single stranding can't be singled out. Bins are not merged or reshaped
-- around suppressed cells.
--
-- security definer so anon can read aggregates of tables it has no grant on.
-- search_path is pinned, the body only reads, and no table or view is granted
-- to anon: this function is the whole public surface.

create or replace function public_stats()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with per_species as (
    select species, count(*) as n
      from sample
     group by species
  ),
  bins as (
    select species, (floor(strand_scl / 5) * 5)::integer as bin_from, count(*) as n
      from sample
     where strand_scl is not null and strand_scl > 0
     group by species, 2
  )
  select jsonb_build_object(
    'total',       (select count(*) from sample),
    'bin_cm',      5,
    -- Day of the last change to any sample record: a "last updated" stamp
    -- for the page. A date only.
    'updated_on',  (select max(modified_at)::date from audit_log where related_stssn is not null),
    'species',     coalesce((
      select jsonb_agg(jsonb_build_object(
               'code',       ps.species,
               'count',      case when ps.n < 5 then null else ps.n end,
               'suppressed', ps.n < 5,
               'bins',       coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'from',       b.bin_from,
                          'to',         b.bin_from + 5,
                          'count',      case when b.n < 5 then null else b.n end,
                          'suppressed', b.n < 5)
                        order by b.bin_from)
                   from bins b
                  where b.species = ps.species), '[]'::jsonb))
             order by ps.n desc, ps.species)
        from per_species ps), '[]'::jsonb)
  );
$$;

comment on function public_stats() is
  'Public aggregates for stats.html and the landing page. Counts under 5 are null + suppressed. No location, people, dates or IDs.';

revoke execute on function public_stats() from public;
grant  execute on function public_stats() to anon, authenticated;
