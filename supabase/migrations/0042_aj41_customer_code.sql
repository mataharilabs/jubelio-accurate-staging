-- AJ-41: Kode Customer pada pesanan. Additive only, no data change.
--
-- public.order_versions already has customer_code (text not null default '', migration 0002). Until now it held
-- the old 3-letter code from the Rapi report (first 3 letters of the buyer name, uppercase, padded with X).
-- From 1 December 2026 the app stores the first 5 characters of the buyer name there instead (letters, digits,
-- "*", spaces, symbols; no trim, no uppercase; Unicode characters, not bytes). A new column is therefore not needed.
-- An empty buyer name gives '' (the column is NOT NULL). Orders before 2026-12-01 keep their old 3-letter code.
-- The order date is order_versions.order_day (the WIB calendar date, same field as the tutup buku check).
--
-- This file only documents the meaning of the column. It does not touch any row.
-- The existing December rows are filled by a SEPARATE file, run by hand after this one and after the app is deployed:
--   supabase/backfills/0042_aj41_customer_code_backfill.sql
-- Does not touch public.batches or public.sales_lines. Apply by hand in the Supabase SQL Editor (project uqzzmrugbuxeivawqfld).

comment on column public.order_versions.customer_code is
  'Kode Customer. Order day >= 2026-12-01 (AJ-41): first 5 characters of customer_name as stored (not trimmed, not uppercased), empty when the name is empty. Earlier orders: old 3-letter Rapi code.';
