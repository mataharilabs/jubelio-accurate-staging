-- AJ-32: Biaya platform per kategori, and a status fix for the SRP suggestion.
-- Additive only. One new table and one replaced read-only function (same signature, same output).
-- Does not touch batches, sales_lines, order data, products, or any other existing function or table.
-- Apply by hand in the Supabase SQL Editor after 0034 and 0035. Safe before or after the app change
-- is merged: until it is applied every category uses the default fees (channel_fee_defaults) and
-- saving a category fee shows a clear message. Do not call /api/seed.
--
--   select to_regclass('public.category_channel_fees');
--   select pg_get_functiondef('public.price_list_order_prices()'::regprocedure) ilike '%upper(btrim(%';
--
-- Price list defaults (Website 5%, POS 10%, Internal 12%, Offline Tier 1 20%, Tier 2 25%,
-- Distributor 30%) live in the app. price_list_settings has no row yet, so nothing to update here;
-- a saved row always wins over the defaults. Calculator scenarios reuse calculator_scenarios (0025):
-- name, sku (nullable), payload jsonb, created_by, timestamps, soft delete. No change needed there.

-- Biaya platform per channel for one category. A row here overrides channel_fee_defaults for that
-- category and channel only; a channel without a row uses the default row. "Pakai default" in the
-- app removes the override row, so the category follows the default again.
create table if not exists public.category_channel_fees (
  category_id uuid not null references public.categories(id) on delete cascade,
  channel text not null,
  admin_pct numeric not null default 0,
  payment_pct numeric not null default 0,
  service_pct numeric not null default 0,
  fixed_per_order numeric not null default 0,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (category_id, channel),
  constraint category_channel_fees_channel_len check (char_length(btrim(channel)) between 1 and 80),
  constraint category_channel_fees_nonneg check (
    admin_pct >= 0 and payment_pct >= 0 and service_pct >= 0 and fixed_per_order >= 0
  ),
  constraint category_channel_fees_pct_max check (admin_pct <= 100 and payment_pct <= 100 and service_pct <= 100)
);

alter table public.category_channel_fees enable row level security;
revoke all on public.category_channel_fees from public, anon, authenticated;
grant select, insert, update, delete on public.category_channel_fees to service_role;
drop policy if exists "service category channel fees" on public.category_channel_fees;
create policy "service category channel fees" on public.category_channel_fees
  for all to service_role using (true) with check (true);

-- Same as 0035 except the status test: upper(btrim(status)) like category_margin_prices() in 0034,
-- so ' returned' or 'Cancelled' are left out too.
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
      and upper(btrim(coalesce(v.status, ''))) not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL')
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
