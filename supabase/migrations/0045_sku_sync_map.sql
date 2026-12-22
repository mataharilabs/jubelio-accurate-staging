-- SKU mapping Jubelio/Web ↔ Accurate for invoice push and HPP pull.
-- Additive only. No drop of existing columns, no delete of existing rows.
-- Soft-delete only (deleted_at). Does not touch batches, sales_lines, products, or order data.
-- Apply by hand in the Supabase SQL Editor after 0044. Safe to run twice. Do not call /api/seed.
-- Do not run this from the app. Do not apply from CI.
--
-- Check afterwards:
--   select sku, accurate_sku, accurate_item_type, accurate_unit_name, accurate_qty, cost_source_sku, hpp_unit_multiplier
--     from public.sku_sync_map where deleted_at is null order by sku;
--   -- MRI001002L plus 11 Bagus Group SKUs
--   select pg_get_functiondef('public.effective_product_cost(text, date)'::regprocedure);
--   -- Accurate rows with unit_cost = 0 are skipped; manual 0 still wins

create table if not exists public.sku_sync_map (
  sku text primary key,
  accurate_sku text not null,
  accurate_item_type text not null default 'single',
  accurate_unit_name text,
  accurate_qty numeric not null default 1,
  cost_source_sku text,
  hpp_unit_multiplier numeric not null default 1,
  notes text not null default '',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text,
  constraint sku_sync_map_sku_present check (length(trim(sku)) > 0),
  constraint sku_sync_map_accurate_sku_present check (length(trim(accurate_sku)) > 0),
  constraint sku_sync_map_item_type check (accurate_item_type in ('single', 'group')),
  constraint sku_sync_map_accurate_qty check (accurate_qty > 0),
  constraint sku_sync_map_hpp_multiplier check (hpp_unit_multiplier > 0)
);

create index if not exists sku_sync_map_active_idx
  on public.sku_sync_map (sku)
  where deleted_at is null;

comment on table public.sku_sync_map is '1 pcs SKU Web/Jubelio mapped to Accurate itemNo, unit, qty, HPP source, and HPP ratio.';
comment on column public.sku_sync_map.sku is 'Web/Jubelio SKU. Benchmark for unit and content.';
comment on column public.sku_sync_map.accurate_sku is 'Accurate itemNo sent on the sales invoice. Defaults to sku.';
comment on column public.sku_sync_map.accurate_item_type is 'single or group. Group items still send the Group SKU on the invoice.';
comment on column public.sku_sync_map.accurate_unit_name is 'Accurate itemUnitName, e.g. Box or Pcs. Null means Accurate base unit.';
comment on column public.sku_sync_map.accurate_qty is 'Quantity of accurate_unit_name per 1 pcs web.';
comment on column public.sku_sync_map.cost_source_sku is 'Accurate SKU queried for HPP when different from accurate_sku (Group parent). Null uses accurate_sku.';
comment on column public.sku_sync_map.hpp_unit_multiplier is 'Converts Accurate base-unit cost to 1 pcs web, e.g. 3 for MRI001002L Box.';
comment on column public.sku_sync_map.deleted_at is 'Soft-delete timestamp. Active mapping has deleted_at null.';

alter table public.sku_sync_map enable row level security;
revoke all on public.sku_sync_map from public, anon, authenticated;
-- Reads may use the authenticated role. Writes go through the app service role,
-- which checks mappings.manage. Direct DELETE is withheld so rows stay soft-deleted.
grant select on public.sku_sync_map to authenticated;

drop policy if exists "admin sku sync map" on public.sku_sync_map;
drop policy if exists "sku sync map read" on public.sku_sync_map;
create policy "sku sync map read" on public.sku_sync_map for select to authenticated using (true);

-- Confirmed initial rows. ON CONFLICT DO NOTHING keeps later admin edits.
insert into public.sku_sync_map (
  sku, accurate_sku, accurate_item_type, accurate_unit_name, accurate_qty, cost_source_sku, hpp_unit_multiplier, notes
) values
  ('MRI001002L', 'MRI001002L', 'single', 'Box', 1, null, 3, '1 pcs web = 1 Box Accurate (3 PCS). HPP = HPP PCS × 3.'),
  ('BGSABLK001L', 'BGSABLK001L', 'group', 'Pcs', 1, '100055', 1, 'Group Accurate. HPP dari SKU induk 100055 (Anti Bau Lemari).'),
  ('BGSABLP001L', 'BGSABLP001L', 'group', 'Pcs', 1, '100055', 1, 'Group Accurate. HPP dari SKU induk 100055 (Anti Bau Lemari).'),
  ('BGSABM001L', 'BGSABM001L', 'group', 'Pcs', 1, '100053', 1, 'Group Accurate. HPP dari SKU induk 100053 (Anti Bau Mobil).'),
  ('BGSABMH001L', 'BGSABMH001L', 'group', 'Pcs', 1, '100053', 1, 'Group Accurate. HPP dari SKU induk 100053 (Anti Bau Mobil).'),
  ('BGSABT001L', 'BGSABT001L', 'group', 'Pcs', 1, '100054', 1, 'Group Accurate. HPP dari SKU induk 100054 (Anti Bau Toilet).'),
  ('BGSSRA450BR', 'BGSSRA450BR', 'group', 'Pcs', 1, 'BGSSRA450', 1, 'Group Accurate. HPP dari SKU induk BGSSRA450.'),
  ('BGSSRA700BR', 'BGSSRA700BR', 'group', 'Pcs', 1, 'BGSSRA700', 1, 'Group Accurate. HPP dari SKU induk BGSSRA700.'),
  ('BGSSRA700HT', 'BGSSRA700HT', 'group', 'Pcs', 1, 'BGSSRA700', 1, 'Group Accurate. HPP dari SKU induk BGSSRA700.'),
  ('BGSSRA700PT', 'BGSSRA700PT', 'group', 'Pcs', 1, 'BGSSRA700', 1, 'Group Accurate. HPP dari SKU induk BGSSRA700.'),
  ('BGSSRARF450PN', 'BGSSRARF450PN', 'group', 'Pcs', 1, 'BGSSRARF450', 1, 'Group Accurate. HPP dari SKU induk BGSSRARF450.'),
  ('BGSSRARF450PP', 'BGSSRARF450PP', 'group', 'Pcs', 1, 'BGSSRARF450', 1, 'Group Accurate. HPP dari SKU induk BGSSRARF450.')
on conflict (sku) do nothing;

-- Accurate 0 is missing HPP, not a valid Rp0 cost. Manual 0 stays an intentional override.
create or replace function public.effective_product_cost(p_sku text, p_as_of date)
returns table (unit_cost numeric, source text, period_month date, carried boolean)
language sql
stable
security invoker
set search_path = public
as $$
  select c.unit_cost, c.source, c.period_month, c.period_month < date_trunc('month', p_as_of)::date
  from public.product_costs c
  where c.sku = p_sku
    and c.period_month <= date_trunc('month', p_as_of)::date
    and (c.source = 'manual' or c.unit_cost > 0)
  order by c.period_month desc, case when c.source = 'manual' then 0 else 1 end, c.fetched_at desc
  limit 1;
$$;

grant execute on function public.effective_product_cost(text, date) to authenticated;

notify pgrst, 'reload schema';
