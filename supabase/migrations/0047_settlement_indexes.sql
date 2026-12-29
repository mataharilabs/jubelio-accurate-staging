-- Supporting indexes for date-ordered settlement pages and line aggregation.
-- Additive only. Does not change functions, grants, or row data.
-- Apply by hand after 0046. Do not run this from the app, do not call /api/seed, and do not apply it from CI.
--
-- CONCURRENTLY statements must run one by one outside a transaction.
-- CREATE INDEX CONCURRENTLY cannot run inside BEGIN/COMMIT or a migrator that wraps the file
-- in a transaction. In the SQL Editor, execute each CREATE INDEX CONCURRENTLY statement
-- separately, then run ANALYZE. If an index build is interrupted, drop the invalid index
-- and retry that statement.
--
-- Apply 0047 before 0048. Then deploy application code that calls settlement_options().

create index concurrently if not exists order_versions_current_day_no_idx
  on public.order_versions (order_day desc, no_pesanan)
  where is_current;

create index concurrently if not exists order_lines_version_revenue_idx
  on public.order_lines (version_id)
  include (revenue_per_unit, qty);

analyze public.order_versions;
analyze public.order_lines;
analyze public.order_fees;
analyze public.order_payments;
analyze public.fee_imports;
