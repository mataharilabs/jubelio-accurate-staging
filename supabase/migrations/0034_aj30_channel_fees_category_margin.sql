-- AJ-30: shared "Biaya platform per channel" and per-product selling price for Kategori.
-- Additive only. Creates one new table and one new read-only function.
-- Does not touch batches, sales_lines, order data, or any existing function.
-- Apply by hand in the Supabase SQL Editor. Safe to apply before or after the app
-- change is merged: until it is applied, Calculator and Kategori fall back to
-- fee values of 0 and Kategori shows products without a selling price.
-- Do not call /api/seed.
--
--   select to_regclass('public.channel_fee_defaults');
--   select proname from pg_proc where proname = 'category_margin_prices';

-- One row per channel. Calculator and Kategori both read and write this table,
-- so the two screens cannot drift apart. No seed rows: a channel without a row is 0.
create table if not exists public.channel_fee_defaults (
  channel text primary key,
  admin_pct numeric not null default 0,
  payment_pct numeric not null default 0,
  service_pct numeric not null default 0,
  fixed_per_order numeric not null default 0,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint channel_fee_defaults_channel_len check (char_length(btrim(channel)) between 1 and 80),
  constraint channel_fee_defaults_nonneg check (
    admin_pct >= 0 and payment_pct >= 0 and service_pct >= 0 and fixed_per_order >= 0
  )
);

alter table public.channel_fee_defaults enable row level security;
revoke all on public.channel_fee_defaults from public, anon, authenticated;
grant select, insert, update on public.channel_fee_defaults to service_role;

drop policy if exists "service channel fee defaults" on public.channel_fee_defaults;
create policy "service channel fee defaults" on public.channel_fee_defaults
  for all to service_role
  using (true)
  with check (true);

-- Selling price per unit for every active product that has a category.
-- Same basis as Calculator history: harga jual per unit before discount
-- (unit_price x qty / qty), per calendar month, for the 3 full calendar months
-- before the current WIB month. The month with the highest price is used, as
-- Calculator does. Cancelled, returned, and deleted orders are left out.
-- Products with no sale in that window are not returned (no price to simulate).
create or replace function public.category_margin_prices()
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
      and upper(btrim(coalesce(v.status, ''))) not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL')
      and l.qty > 0
      and coalesce(l.unit_price, 0) > 0
      and l.sku in (select p.sku from public.products p where p.active and p.category_id is not null)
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

revoke all on function public.category_margin_prices() from public, anon, authenticated;
grant execute on function public.category_margin_prices() to service_role;
