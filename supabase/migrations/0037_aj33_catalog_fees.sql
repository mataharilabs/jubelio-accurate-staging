-- AJ-33: Kategori and Brand master screens.
-- Additive only. Does not drop or change any existing table, column, or function, and does not touch
-- batches, sales_lines, products, or order data. channel_fee_defaults stays in the database but the
-- app no longer reads it: platform fees now live only on categories (category_channel_fees, 0036).
-- Apply by hand in the Supabase SQL Editor after 0036. Safe before or after the app change is merged,
-- and safe to run twice (nothing is overwritten). Do not call /api/seed.
--
--   select count(*) from public.category_channel_fees;               -- 7 per category afterwards
--   select column_name from information_schema.columns
--     where table_schema = 'public' and table_name = 'brands' and column_name = 'note';

-- 1. Keterangan for brands (categories already have a note column). Empty by default.
alter table public.brands add column if not exists note text not null default '';

-- 2. One-time copy of the current default fees into every category, so no category loses its fees
-- when the default fee section is removed. A category gets all 7 channels (Shopee, TikTok Shop,
-- Tokopedia, Lazada, Blibli, POS, Website). A channel the category already has a row for (an AJ-32
-- "Khusus" override) is kept as it is; the others come from channel_fee_defaults, or 0 when the
-- default table has no row for that channel. Deleted categories are included so a restored category
-- is complete too. This is category configuration, not order data.
insert into public.category_channel_fees
  (category_id, channel, admin_pct, payment_pct, service_pct, fixed_per_order, updated_by)
select c.id,
       ch.channel,
       coalesce(d.admin_pct, 0),
       coalesce(d.payment_pct, 0),
       coalesce(d.service_pct, 0),
       coalesce(d.fixed_per_order, 0),
       'aj33-copy-default-fees'
from public.categories c
cross join (values ('Shopee'), ('TikTok Shop'), ('Tokopedia'), ('Lazada'), ('Blibli'), ('POS'), ('Website')) as ch(channel)
left join public.channel_fee_defaults d on lower(btrim(d.channel)) = lower(ch.channel)
on conflict (category_id, channel) do nothing;
