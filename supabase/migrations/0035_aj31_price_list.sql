-- AJ-31: Price List. Additive only. Two new tables and one new read-only function.
-- Does not touch batches, sales_lines, order data, or any existing function.
-- Apply by hand in the Supabase SQL Editor. Safe before or after the app change is merged:
-- until it is applied the Price List page opens with the default discounts (POS and Website 5%,
-- Internal 7%, Tier 1 10%, Tier 2 20%, Distributor 30%), no SRP, and saving shows a clear message.
-- Needs 0034 (channel_fee_defaults) only for the margin fees; without it fees are 0.
-- Do not call /api/seed.
--
--   select to_regclass('public.product_price_list'), to_regclass('public.price_list_settings');
--   select proname from pg_proc where proname = 'price_list_order_prices';

-- SRP (harga marketplace) per product. A cleared SRP stays as a row with srp = null, so who
-- cleared it and when is kept. Nothing is ever deleted from this table by the app.
create table if not exists public.product_price_list (
  sku text primary key references public.products(sku) on delete cascade,
  srp numeric,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint product_price_list_srp_nonneg check (srp is null or srp >= 0)
);

-- One row (id = 1): discount per channel off SRP, rounding, and the marketplace fee used for margin.
-- discounts is {"pos": 5, "website": 5, ...}. A missing key uses the default in the app.
create table if not exists public.price_list_settings (
  id integer primary key default 1,
  discounts jsonb not null default '{}'::jsonb,
  rounding_step numeric not null default 100,
  rounding_mode text not null default 'nearest',
  marketplace_fee text not null default 'highest',
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint price_list_settings_single check (id = 1),
  constraint price_list_settings_discounts_object check (jsonb_typeof(discounts) = 'object'),
  constraint price_list_settings_step check (rounding_step >= 1 and rounding_step <= 100000),
  constraint price_list_settings_mode check (rounding_mode in ('nearest', 'up', 'down'))
);

alter table public.product_price_list enable row level security;
revoke all on public.product_price_list from public, anon, authenticated;
grant select, insert, update on public.product_price_list to service_role;
drop policy if exists "service product price list" on public.product_price_list;
create policy "service product price list" on public.product_price_list
  for all to service_role using (true) with check (true);

alter table public.price_list_settings enable row level security;
revoke all on public.price_list_settings from public, anon, authenticated;
grant select, insert, update on public.price_list_settings to service_role;
drop policy if exists "service price list settings" on public.price_list_settings;
create policy "service price list settings" on public.price_list_settings
  for all to service_role using (true) with check (true);

-- Suggested SRP for every active product (not only categorised ones, unlike category_margin_prices()):
-- harga jual per unit before discount (unit_price x qty / qty), per calendar month, for the 3 full
-- calendar months before the current WIB month; the month with the highest price. Same basis as
-- Calculator history and Kategori. Cancelled, returned, and deleted orders are left out.
-- Read only. The app shows it as a suggestion and never saves it by itself.
create or replace function public.price_list_order_prices()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $fn$
  with win as (
    select date_trunc('month', (timezone('Asia/Jakarta', now()))::date)::date as m0
  ), sold as (
    select l.sku,
           date_trunc('month', v.order_day)::date as month,
           sum(l.qty) as qty,
           sum(l.unit_price * l.qty) as price_base
    from public.order_lines l
    join public.order_versions v on v.id = l.version_id
    cross join win
    where v.is_current
      and v.order_day >= (win.m0 - interval '3 months')::date
      and v.order_day < win.m0
      and v.source not in ('cancel', 'manual_delete')
      and coalesce(v.data_status, 'active') = 'active'
      and coalesce(v.status, '') not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL')
      and l.qty > 0
      and coalesce(l.unit_price, 0) > 0
      and l.sku in (select p.sku from public.products p where p.active)
    group by l.sku, date_trunc('month', v.order_day)::date
  ), best as (
    select distinct on (sku) sku, month, qty, round(price_base / qty, 2) as price
    from sold
    order by sku, price_base / qty desc, month desc
  )
  select coalesce(
    jsonb_agg(jsonb_build_object('sku', sku, 'price', price, 'month', month, 'qty', qty) order by sku),
    '[]'::jsonb
  )
  from best;
$fn$;

revoke all on function public.price_list_order_prices() from public, anon, authenticated;
grant execute on function public.price_list_order_prices() to service_role;
