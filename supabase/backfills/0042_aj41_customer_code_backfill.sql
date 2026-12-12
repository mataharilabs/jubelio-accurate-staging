-- AJ-41 backfill: Kode Customer for orders on or after 2026-12-01 (WIB order day).
-- NOT a migration. Run by hand in the Supabase SQL Editor (project uqzzmrugbuxeivawqfld) after the app with AJ-41 is deployed.
-- Safe to run again: it only touches rows whose code differs from the rule.
--
-- Rule (same as src/lib/cleanup/customer-code.ts): first 5 characters of customer_name exactly as stored
-- (left() counts characters, not bytes; no trim, no upper). A blank name gives ''. Earlier orders are not touched.
-- Only the CURRENT version of each order is updated. Older versions of an order are history and stay as they were.
-- No new version is created, so nothing is re-queued for Accurate and no sync state changes.
-- Does not touch public.batches or public.sales_lines.

-- 1. Dry run: how many rows change.
select count(*) as will_update
from public.order_versions
where is_current
  and order_day >= date '2026-12-01'
  and customer_code is distinct from (case when btrim(customer_name) = '' then '' else left(customer_name, 5) end);

-- 2. The update.
update public.order_versions
set customer_code = case when btrim(customer_name) = '' then '' else left(customer_name, 5) end
where is_current
  and order_day >= date '2026-12-01'
  and customer_code is distinct from (case when btrim(customer_name) = '' then '' else left(customer_name, 5) end);

-- 3. Check: should return 0.
select count(*) as still_wrong
from public.order_versions
where is_current
  and order_day >= date '2026-12-01'
  and customer_code is distinct from (case when btrim(customer_name) = '' then '' else left(customer_name, 5) end);
