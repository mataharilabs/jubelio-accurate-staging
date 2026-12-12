-- AJ-40: Refresh HPP per bulan (pratinjau, konfirmasi, lalu terapkan). Additive only.
-- Adds nullable columns to public.hpp_sync_runs so a run can say which month it targets, keep the
-- Accurate readings of a preview, and keep the summary (rows changed, total HPP before/after, and the
-- manual HPP rows that the refresh replaces, with their old values, as the audit trail).
-- No backfill, no constraint on existing rows, no index, no trigger. Does not touch public.product_costs,
-- public.batches, public.sales_lines, or any order row.
--
-- The app falls back to the old columns when these are missing, so the daily/cron sync keeps working
-- before this file is applied. Only the new "Refresh HPP per bulan" preview needs it and says so.
--
-- Apply by hand in the Supabase SQL Editor (project uqzzmrugbuxeivawqfld).

alter table public.hpp_sync_runs add column if not exists mode text;
alter table public.hpp_sync_runs add column if not exists target_month date;
alter table public.hpp_sync_runs add column if not exists summary jsonb;
alter table public.hpp_sync_runs add column if not exists readings jsonb;
alter table public.hpp_sync_runs add column if not exists writes jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'hpp_sync_runs_mode_check') then
    alter table public.hpp_sync_runs
      add constraint hpp_sync_runs_mode_check check (mode is null or mode in ('cron', 'gaps', 'refresh', 'preview'));
  end if;
end $$;

comment on column public.hpp_sync_runs.mode is 'cron | gaps | refresh | preview (AJ-40). Null before 0041.';
comment on column public.hpp_sync_runs.target_month is 'First day of the month a preview run reads (AJ-40).';
comment on column public.hpp_sync_runs.summary is 'Preview summary and, once applied, who applied it and how many rows were written (AJ-40).';
comment on column public.hpp_sync_runs.readings is 'Raw Accurate readings while a preview is still reading (AJ-40). Cleared when the preview finishes.';
comment on column public.hpp_sync_runs.writes is 'Rows an apply will write to product_costs, fixed at preview time (AJ-40).';

notify pgrst, 'reload schema';
