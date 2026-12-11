-- AJ-34: Price List and Calculator (one model), master channel penjualan.
-- Additive only. No drop, no delete. Does not touch batches, sales_lines, products, or order data.
-- Old tables stay as they are: calculator_scenarios (0025), product_price_list and price_list_settings
-- (0035), channel_fee_defaults (0034). The app no longer reads them.
-- Apply by hand in the Supabase SQL Editor after 0037. Safe to run twice. Do not call /api/seed.
--
-- Check afterwards:
--   select name, sort_order, has_platform_fee from public.sales_channels order by sort_order;   -- 11 rows
--   select channel, channel_id is not null as linked from public.category_channel_fees;          -- all linked
--   select type, name from public.price_lists;                                                   -- migrated Calculator entries

-- 1. Master channel penjualan. Order = sort_order. Soft delete = deleted_at.
create table if not exists public.sales_channels (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  note text not null default '',
  sort_order integer not null default 0,
  has_platform_fee boolean not null default false,
  created_at timestamptz not null default now(),
  created_by text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  deleted_at timestamptz,
  deleted_by text,
  constraint sales_channels_name_len check (char_length(btrim(name)) between 1 and 80)
);
-- Unique name, ignoring case and outer spaces (deleted rows included: restore instead of re-adding).
create unique index if not exists sales_channels_name_key on public.sales_channels (lower(btrim(name)));
create index if not exists sales_channels_order_idx on public.sales_channels (sort_order) where deleted_at is null;

insert into public.sales_channels (name, sort_order, has_platform_fee, created_by, updated_by)
values
  ('Shopee', 10, true, 'aj34-seed', 'aj34-seed'),
  ('TikTok Shop', 20, true, 'aj34-seed', 'aj34-seed'),
  ('Tokopedia', 30, true, 'aj34-seed', 'aj34-seed'),
  ('Lazada', 40, true, 'aj34-seed', 'aj34-seed'),
  ('Blibli', 50, true, 'aj34-seed', 'aj34-seed'),
  ('POS', 60, true, 'aj34-seed', 'aj34-seed'),
  ('Website', 70, true, 'aj34-seed', 'aj34-seed'),
  ('Internal', 80, false, 'aj34-seed', 'aj34-seed'),
  ('Reseller Tier 1', 90, false, 'aj34-seed', 'aj34-seed'),
  ('Reseller Tier 2', 100, false, 'aj34-seed', 'aj34-seed'),
  ('Distributor', 110, false, 'aj34-seed', 'aj34-seed')
on conflict ((lower(btrim(name)))) do nothing;

-- 2. Link category fees to the master channel. The text column stays the key (and is kept in sync on
-- rename by the app); existing rows (Sabun Mandi, 7 rows) are only given their channel_id.
alter table public.category_channel_fees add column if not exists channel_id uuid references public.sales_channels(id);
update public.category_channel_fees f
set channel_id = c.id
from public.sales_channels c
where f.channel_id is null and lower(btrim(f.channel)) = lower(btrim(c.name));
create index if not exists category_channel_fees_channel_idx on public.category_channel_fees (channel_id);

-- 3. Price list entries. type 'price_list' (produk yang sudah dijual) or 'calculator' (calon produk baru).
create table if not exists public.price_lists (
  id uuid primary key default gen_random_uuid(),
  type text not null default 'price_list',
  name text not null,
  component_type text,
  sku text not null default '',
  category_id uuid references public.categories(id),
  hpp numeric,
  hpp_includes_ppn boolean not null default true,
  srp numeric,
  target_margin_pct numeric not null default 10,
  note text not null default '',
  store_discount_mode text not null default 'percent',
  store_discount_value numeric not null default 0,
  acos_mode text not null default 'percent',
  acos_value numeric not null default 0,
  affiliate_pct numeric not null default 0,
  packing_per_order numeric not null default 0,
  voucher_discount_pct numeric not null default 0,
  voucher_max_discount numeric,
  voucher_min_spend numeric,
  voucher_platform_pct numeric not null default 0,
  voucher_seller_pct numeric not null default 100,
  ignore_voucher boolean not null default false,
  qty_mode text not null default 'manual',
  quantity integer not null default 1,
  exclude_ppn boolean not null default false,
  legacy_scenario_id uuid unique,
  created_at timestamptz not null default now(),
  created_by text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  deleted_at timestamptz,
  deleted_by text,
  constraint price_lists_type check (type in ('price_list', 'calculator')),
  constraint price_lists_component check (component_type is null or component_type in ('single', 'bundle')),
  constraint price_lists_name_len check (char_length(btrim(name)) between 1 and 160),
  constraint price_lists_modes check (store_discount_mode in ('percent', 'nominal') and acos_mode in ('percent', 'nominal') and qty_mode in ('manual', 'moq')),
  constraint price_lists_nonneg check (
    coalesce(hpp, 0) >= 0 and coalesce(srp, 0) >= 0 and store_discount_value >= 0 and acos_value >= 0
    and affiliate_pct >= 0 and packing_per_order >= 0 and voucher_discount_pct >= 0
    and coalesce(voucher_max_discount, 0) >= 0 and coalesce(voucher_min_spend, 0) >= 0
    and voucher_platform_pct >= 0 and voucher_seller_pct >= 0 and quantity >= 1
  )
);
create index if not exists price_lists_type_idx on public.price_lists (type, updated_at desc);

-- Komponen (Single: one product; Bundle: several products with qty). A removed component is active = false.
create table if not exists public.price_list_components (
  price_list_id uuid not null references public.price_lists(id),
  sku text not null,
  qty numeric not null default 1,
  sort_order integer not null default 0,
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (price_list_id, sku),
  constraint price_list_components_qty check (qty > 0)
);

-- Channel penjualan per entry: Dijual, Disc dari SRP, MoQ.
create table if not exists public.price_list_channels (
  price_list_id uuid not null references public.price_lists(id),
  channel_id uuid not null references public.sales_channels(id),
  sold boolean not null default true,
  discount_pct numeric not null default 0,
  moq integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (price_list_id, channel_id),
  constraint price_list_channels_values check (discount_pct >= 0 and discount_pct <= 100 and moq >= 1)
);
create index if not exists price_list_channels_channel_idx on public.price_list_channels (channel_id);

alter table public.sales_channels enable row level security;
alter table public.price_lists enable row level security;
alter table public.price_list_components enable row level security;
alter table public.price_list_channels enable row level security;
revoke all on public.sales_channels, public.price_lists, public.price_list_components, public.price_list_channels from public, anon, authenticated;
grant select, insert, update on public.sales_channels, public.price_lists, public.price_list_components, public.price_list_channels to service_role;

drop policy if exists "service sales channels" on public.sales_channels;
create policy "service sales channels" on public.sales_channels for all to service_role using (true) with check (true);
drop policy if exists "service price lists" on public.price_lists;
create policy "service price lists" on public.price_lists for all to service_role using (true) with check (true);
drop policy if exists "service price list components" on public.price_list_components;
create policy "service price list components" on public.price_list_components for all to service_role using (true) with check (true);
drop policy if exists "service price list channels" on public.price_list_channels;
create policy "service price list channels" on public.price_list_channels for all to service_role using (true) with check (true);

-- 4. Saved Calculator scenarios (0025, not deleted) become Calculator entries. The old table is kept.
-- HPP was HPP inkl. PPN; harga jual becomes SRP; the scenario's own fee numbers are not copied (fees now
-- come from the category, and a migrated entry has no category). A nominal buyer voucher becomes 0%.
insert into public.price_lists (
  type, name, hpp, hpp_includes_ppn, srp, target_margin_pct, note,
  store_discount_mode, store_discount_value, acos_mode, acos_value, affiliate_pct, packing_per_order,
  voucher_discount_pct, voucher_max_discount, voucher_min_spend, voucher_platform_pct, voucher_seller_pct,
  ignore_voucher, quantity, exclude_ppn, legacy_scenario_id, created_at, created_by, updated_at, updated_by
)
select 'calculator',
       left(btrim(s.name), 160),
       greatest(coalesce((s.payload->>'hpp')::numeric, 0), 0),
       true,
       greatest(coalesce((s.payload->>'sellingPrice')::numeric, 0), 0),
       coalesce((s.payload->>'targetMarginPct')::numeric, 10),
       'Dipindahkan dari skenario Calculator lama.',
       case when s.payload#>>'{discount,mode}' = 'nominal' then 'nominal' else 'percent' end,
       greatest(coalesce((s.payload#>>'{discount,value}')::numeric, 0), 0),
       case when s.payload#>>'{marketing,mode}' = 'nominal' then 'nominal' else 'percent' end,
       greatest(coalesce((s.payload#>>'{marketing,value}')::numeric, 0), 0),
       greatest(coalesce((s.payload->>'affiliatePct')::numeric, 0), 0),
       greatest(coalesce((s.payload->>'packingPerOrder')::numeric, 0), 0),
       case when coalesce(s.payload#>>'{voucher,discount,mode}', 'percent') = 'percent'
            then greatest(coalesce((s.payload#>>'{voucher,discount,value}')::numeric, 0), 0) else 0 end,
       nullif(greatest(coalesce((s.payload#>>'{voucher,maxDiscount}')::numeric, 0), 0), 0),
       nullif(greatest(coalesce((s.payload#>>'{voucher,minSpend}')::numeric, 0), 0), 0),
       greatest(coalesce((s.payload#>>'{voucher,platformPct}')::numeric, 0), 0),
       greatest(coalesce((s.payload#>>'{voucher,sellerPct}')::numeric, 100), 0),
       coalesce((s.payload->>'ignoreVoucher')::boolean, false),
       greatest(coalesce(round((s.payload->>'quantity')::numeric)::integer, 1), 1),
       coalesce((s.payload->>'excludePpn')::boolean, false),
       s.id, s.created_at, s.created_by, s.updated_at, s.created_by
from public.calculator_scenarios s
where s.deleted_at is null and char_length(btrim(s.name)) >= 1
on conflict (legacy_scenario_id) do nothing;

-- Channels of a migrated entry: Dijual = the channel was in the scenario's fee table. Disc 0%, MoQ 1.
insert into public.price_list_channels (price_list_id, channel_id, sold, discount_pct, moq)
select p.id, c.id,
       exists (
         select 1 from jsonb_array_elements(coalesce(s.payload->'channels', '[]'::jsonb)) e
         where lower(btrim(e->>'channel')) = lower(btrim(c.name))
       ),
       0, 1
from public.price_lists p
join public.calculator_scenarios s on s.id = p.legacy_scenario_id
cross join public.sales_channels c
where c.deleted_at is null
on conflict (price_list_id, channel_id) do nothing;
