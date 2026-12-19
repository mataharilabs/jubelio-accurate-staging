-- ACOS, Qty, and co-funded voucher toggle per sales channel on Price List / Calculator.
-- Additive only. No drop, no delete. Does not touch batches, sales_lines, products, or order data.
-- Apply by hand in the Supabase SQL Editor after 0043. Safe to run twice. Do not call /api/seed.
-- Do not run this from the app.
--
-- Check afterwards:
--   select column_name from information_schema.columns
--     where table_schema = 'public' and table_name = 'price_list_channels'
--     order by column_name;
--   -- acos_mode, acos_value, quantity, use_voucher present
--   select count(*) from public.price_list_channels where acos_mode is null or quantity is null or use_voucher is null;
--   -- 0 after the backfill below

alter table public.price_list_channels add column if not exists acos_mode text;
alter table public.price_list_channels add column if not exists acos_value numeric;
alter table public.price_list_channels add column if not exists quantity integer;
alter table public.price_list_channels add column if not exists use_voucher boolean;

-- Old rows keep the header ACOS, header Qty, and the inverse of the global ignore_voucher flag.
update public.price_list_channels c
set
  acos_mode = coalesce(c.acos_mode, p.acos_mode, 'percent'),
  acos_value = coalesce(c.acos_value, p.acos_value, 0),
  quantity = coalesce(c.quantity, p.quantity, 1),
  use_voucher = coalesce(c.use_voucher, not coalesce(p.ignore_voucher, false))
from public.price_lists p
where p.id = c.price_list_id
  and (c.acos_mode is null or c.acos_value is null or c.quantity is null or c.use_voucher is null);

alter table public.price_list_channels drop constraint if exists price_list_channels_acos_mode;
alter table public.price_list_channels
  add constraint price_list_channels_acos_mode check (acos_mode is null or acos_mode in ('percent', 'nominal'));
alter table public.price_list_channels drop constraint if exists price_list_channels_acos_value;
alter table public.price_list_channels
  add constraint price_list_channels_acos_value check (acos_value is null or acos_value >= 0);
alter table public.price_list_channels drop constraint if exists price_list_channels_quantity;
alter table public.price_list_channels
  add constraint price_list_channels_quantity check (quantity is null or quantity >= 1);
