-- Bagus Group SKUs use Accurate's default unit. Null accurate_unit_name means
-- the invoice omits itemUnitName. MRI001002L stays Box.
-- Additive only. Updates the 11 Bagus rows only when they still have the old
-- seed value 'Pcs'. A later admin unit other than Pcs stays unchanged.
-- Does not touch batches, sales_lines, products, or order data.
-- Apply by hand in the Supabase SQL Editor after 0045. Safe to run twice.
-- Do not call /api/seed. Do not run this from the app. Do not apply from CI.
--
-- Check afterwards:
--   select sku, accurate_unit_name
--     from public.sku_sync_map
--    where sku like 'BGS%' and deleted_at is null
--    order by sku;
--   -- accurate_unit_name is null for the 11 Group SKUs unless an admin changed it
--   select sku, accurate_unit_name from public.sku_sync_map where sku = 'MRI001002L';
--   -- Box

update public.sku_sync_map
   set accurate_unit_name = null,
       updated_at = now()
 where deleted_at is null
   and accurate_unit_name = 'Pcs'
   and sku in (
     'BGSABLK001L',
     'BGSABLP001L',
     'BGSABM001L',
     'BGSABMH001L',
     'BGSABT001L',
     'BGSSRA450BR',
     'BGSSRA700BR',
     'BGSSRA700HT',
     'BGSSRA700PT',
     'BGSSRARF450PN',
     'BGSSRARF450PP'
   );

notify pgrst, 'reload schema';
