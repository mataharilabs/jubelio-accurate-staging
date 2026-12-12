-- AJ-36: Mapping Provinsi & Kota. Additive only.
-- Adds two nullable timestamps to public.review_items so a closed review shows when it was closed
-- and an import that touches it again is traceable. No backfill, no constraint, no index, no trigger.
-- Does not touch public.batches or public.sales_lines, and does not change any other table or row.
--
-- The app writes both columns when it closes a review (resolveReview). Until this file is applied the
-- app falls back to updating status only, so deploying the code first is safe.
--
-- Apply by hand in the Supabase SQL Editor (project uqzzmrugbuxeivawqfld).

alter table public.review_items add column if not exists resolved_at timestamptz;
alter table public.review_items add column if not exists updated_at timestamptz;

comment on column public.review_items.resolved_at is 'When the review was closed (AJ-36). Null for reviews closed before 0040 and for open reviews.';
comment on column public.review_items.updated_at is 'Last change made by the app (AJ-36). Null before 0040.';
