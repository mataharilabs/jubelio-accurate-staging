-- Dashboard Produk: line-level report for the selected sales-line SKUs.
-- A bundle is already split into component lines (order_lines.sku is the component,
-- bundle_key keeps the parent). Profit Produk is that line:
--   line_revenue − HPP − the platform fee allocated to the line.
-- This function filters and sums those lines. It does not roll a component back up
-- to the parent bundle, and it does not give a selected SKU another SKU's fee.
-- sku_fee_shares still splits a shared fee across every line SKU on the order;
-- only the selected SKUs' shares are kept.
--
-- Additive. New function only. Does not replace dashboard_report or orders_page.
-- Does not drop tables or rewrite rows. Do not apply from the app.

create or replace function public.dashboard_produk(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  dfrom date := coalesce(nullif(p->>'from', '')::date, date '0001-01-01');
  dto date := coalesce(nullif(p->>'to', '')::date, date '9999-12-31');
  gran text := coalesce(nullif(p->>'granularity', ''), 'day');
  include_returns boolean := coalesce(p->>'includeReturns', '') in ('1', 'true', 't');
  result jsonb;
begin
  with scoped as materialized (
    select
      s.no_pesanan,
      s.order_day,
      s.channel,
      s.store_name,
      s.status,
      s.province,
      s.city,
      s.sku,
      s.product_name,
      s.sub_total,
      s.line_revenue,
      s.line_qty,
      coalesce(br.name, '') as brand_name,
      coalesce(cat.name, '') as category_name,
      nullif(pr.name, '') as master_name,
      case when cost.unit_cost is null then 0 else round(cost.unit_cost * 1.11) * s.line_qty end as hpp_line,
      (cost.unit_cost is null) as hpp_miss,
      (
        upper(btrim(coalesce(s.status, ''))) in ('CANCELED', 'CANCELLED', 'CANCEL')
        or upper(btrim(coalesce(s.status, ''))) like 'CANCEL%'
      ) as is_cancel,
      upper(btrim(coalesce(s.status, ''))) = 'RETURNED' as is_return,
      lower(btrim(coalesce(s.channel, ''))) in ('shopee', 'tiktok', 'tokopedia', 'lazada', 'blibli') as is_mp
    from public.v_sales_current s
    left join public.products pr on pr.sku = s.sku
    left join public.brands br on br.id = pr.brand_id
    left join public.categories cat on cat.id = pr.category_id
    left join lateral public.effective_product_cost(s.sku, s.order_day) cost on true
    where s.order_day between dfrom and dto
      and (coalesce(jsonb_array_length(p->'stores'), 0) = 0 or s.store_name in (select jsonb_array_elements_text(p->'stores')))
      and (coalesce(jsonb_array_length(p->'provinces'), 0) = 0 or s.province in (select jsonb_array_elements_text(p->'provinces')))
      and (coalesce(jsonb_array_length(p->'cities'), 0) = 0 or s.city in (select jsonb_array_elements_text(p->'cities')))
      and (coalesce(jsonb_array_length(p->'couriers'), 0) = 0 or s.kurir in (select jsonb_array_elements_text(p->'couriers')))
      -- Sales line after the bundle split. Empty means every component SKU.
      and (coalesce(jsonb_array_length(p->'skus'), 0) = 0 or s.sku in (select jsonb_array_elements_text(p->'skus')))
      and (coalesce(jsonb_array_length(p->'brands'), 0) = 0 or coalesce(br.name, '') in (select jsonb_array_elements_text(p->'brands')))
      and (coalesce(jsonb_array_length(p->'categories'), 0) = 0 or coalesce(cat.name, '') in (select jsonb_array_elements_text(p->'categories')))
  ),
  kept as (
    select * from scoped
    where not is_cancel
      and (include_returns or not is_return)
      and (
        coalesce(jsonb_array_length(p->'statuses'), 0) = 0
        or status in (select jsonb_array_elements_text(p->'statuses'))
      )
  ),
  filtered as (
    select * from kept
    where (
      coalesce(jsonb_array_length(p->'channels'), 0) = 0
      or channel in (select jsonb_array_elements_text(p->'channels'))
    )
  ),
  returned as (
    select * from scoped
    where is_return
      and not is_cancel
      and (
        coalesce(jsonb_array_length(p->'channels'), 0) = 0
        or channel in (select jsonb_array_elements_text(p->'channels'))
      )
  ),
  fee_ids as (
    select coalesce(array_agg(distinct no_pesanan), '{}'::text[]) as ids from filtered
  ),
  sku_fees as (
    select * from public.sku_fee_shares((select ids from fee_ids), true)
  ),
  has_fee as (
    select f.no_pesanan
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from filtered)
    group by f.no_pesanan
  ),
  lined as (
    select
      f.*,
      coalesce(sf.fee, 0) as sku_fee,
      sum(f.line_revenue) over (partition by f.no_pesanan, f.sku) as sku_revenue,
      count(*) over (partition by f.no_pesanan, f.sku) as sku_lines,
      (h.no_pesanan is not null) as has_fee
    from filtered f
    left join sku_fees sf on sf.no_pesanan = f.no_pesanan and sf.sku = f.sku
    left join has_fee h on h.no_pesanan = f.no_pesanan
  ),
  -- Same split as Profit Produk: the SKU fee is spread across that SKU's lines by revenue.
  priced as (
    select
      l.*,
      case
        when l.sku_revenue <> 0 then l.sku_fee * l.line_revenue / l.sku_revenue
        when l.sku_lines > 0 then l.sku_fee / l.sku_lines
        else 0
      end as line_fee
    from lined l
  ),
  kpis as (
    select
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders,
      count(distinct order_day) as days,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      count(distinct sku) filter (where hpp_miss) as missing_skus,
      coalesce(sum(line_revenue) filter (where is_mp), 0) as mp_net,
      coalesce(sum(line_revenue) filter (where is_mp and has_fee), 0) as mp_covered
    from priced
  ),
  return_kpi as (
    select
      count(distinct no_pesanan) as orders,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(line_qty), 0) as qty
    from returned
  ),
  trend as (
    select
      case
        when gran = 'month' then to_char(date_trunc('month', order_day), 'YYYY-MM')
        when gran = 'week' then to_char(date_trunc('week', order_day)::date, 'YYYY-MM-DD')
        else to_char(order_day, 'YYYY-MM-DD')
      end as bucket,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      count(distinct no_pesanan) as orders
    from priced
    where order_day is not null
    group by 1
  ),
  channels as (
    select channel as key,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders,
      coalesce(sum(line_revenue) filter (where is_mp), 0) as mp_net,
      coalesce(sum(line_revenue) filter (where is_mp and has_fee), 0) as mp_covered,
      bool_or(hpp_miss) as miss
    from priced
    group by channel
  ),
  stores as (
    select store_name as key,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders,
      coalesce(sum(line_revenue) filter (where is_mp), 0) as mp_net,
      coalesce(sum(line_revenue) filter (where is_mp and has_fee), 0) as mp_covered,
      bool_or(hpp_miss) as miss
    from priced
    group by store_name
  ),
  alloc_base as (
    select store_name as store, channel,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee
    from priced
    group by store_name, channel
  ),
  return_sku as (
    select sku,
      coalesce(sum(line_qty), 0) as qty,
      coalesce(sum(line_revenue), 0) as net,
      count(distinct no_pesanan) as orders
    from returned
    where coalesce(sku, '') <> ''
    group by sku
  ),
  products as (
    select p.sku, p.name, p.brand, p.category, p.gross, p.net, p.hpp, p.fee, p.qty, p.orders, p.miss,
      coalesce(r.qty, 0) as return_qty,
      coalesce(r.net, 0) as return_net,
      coalesce(r.orders, 0) as return_orders
    from (
      select sku,
        coalesce(max(master_name), max(product_name), sku) as name,
        max(brand_name) as brand,
        max(category_name) as category,
        coalesce(sum(sub_total), 0) as gross,
        coalesce(sum(line_revenue), 0) as net,
        coalesce(sum(hpp_line), 0) as hpp,
        coalesce(sum(line_fee), 0) as fee,
        coalesce(sum(line_qty), 0) as qty,
        count(distinct no_pesanan) as orders,
        bool_or(hpp_miss) as miss
      from priced
      group by sku
    ) p
    left join return_sku r on r.sku = p.sku
  ),
  brand_rows as (
    select brand_name as key,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders,
      bool_or(hpp_miss) as miss
    from priced
    where brand_name <> ''
    group by brand_name
  ),
  category_rows as (
    select category_name as key,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders,
      bool_or(hpp_miss) as miss
    from priced
    where category_name <> ''
    group by category_name
  ),
  provinces as (
    select province as key,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders
    from priced
    group by province
  ),
  cities as (
    select city as key,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders
    from priced
    group by city
  ),
  missing as (
    select sku from priced where hpp_miss group by sku order by sku limit 4
  )
  select jsonb_build_object(
    'kpis', (select jsonb_build_object(
      'gross', gross, 'net', net, 'disc', gross - net, 'qty', qty, 'orders', orders, 'days', days,
      'aov', case when orders = 0 then 0 else net / orders end,
      'hpp', hpp, 'fee', fee, 'marketing', 0, 'profit', net - hpp - fee,
      'missingSkus', missing_skus,
      'missingSkuSample', coalesce((select jsonb_agg(sku) from missing), '[]'::jsonb),
      'returnsOrders', coalesce((select orders from return_kpi), 0),
      'returnsNet', coalesce((select net from return_kpi), 0),
      'returnsQty', coalesce((select qty from return_kpi), 0),
      'mpNet', mp_net,
      'mpCovered', mp_covered
    ) from kpis),
    'trend', coalesce((select jsonb_agg(jsonb_build_object(
      'bucket', bucket, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee, 'orders', orders
    ) order by bucket) from trend), '[]'::jsonb),
    'channels', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'mpNet', mp_net, 'mpCovered', mp_covered, 'miss', miss
    ) order by net desc) from channels), '[]'::jsonb),
    'stores', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'mpNet', mp_net, 'mpCovered', mp_covered, 'miss', miss
    ) order by net desc) from stores), '[]'::jsonb),
    'allocBase', coalesce((select jsonb_agg(jsonb_build_object(
      'store', store, 'channel', channel, 'net', net, 'hpp', hpp, 'fee', fee
    )) from alloc_base), '[]'::jsonb),
    'products', coalesce((select jsonb_agg(jsonb_build_object(
      'sku', sku, 'key', sku, 'name', name, 'brand', brand, 'category', category,
      'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'miss', miss,
      'returnQty', return_qty, 'returnNet', return_net, 'returnOrders', return_orders
    ) order by net desc) from products), '[]'::jsonb),
    'provinces', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders
    ) order by net desc) from provinces), '[]'::jsonb),
    'cities', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders
    ) order by net desc) from cities), '[]'::jsonb),
    'brands', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'miss', miss
    ) order by net desc) from brand_rows), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'miss', miss
    ) order by net desc) from category_rows), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.dashboard_produk(jsonb) from public, anon;
grant execute on function public.dashboard_produk(jsonb) to authenticated, service_role;
