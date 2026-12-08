-- AJ-24: Exclude PPN switch, loss-order summary on the dashboard, and a scoped loss filter on Master Pesanan.
--
-- Exclude PPN (p.excludePpn = true): revenue (sub_total, line_revenue, unit prices on Master Pesanan) is divided
-- by 1.11 and HPP is round(unit cost) x qty (no x1.11 markup). Platform fees are NOT changed.
-- dashboard_report: also returns lossOrders { orders, loss, rows[40] } = orders with profit < 0
--   (profit = net - hpp - platform fee; same stats rows as worstOrders; cancelled and, by default, returned excluded).
-- dashboard_produk: Exclude PPN only.
-- orders_page: excludePpn, and special = profit / loss / zero judge the profit of the lines the filters kept when a
--   sku or brand filter is set (matches the dashboard); otherwise the whole-order profit (unchanged).
--   special = 'loss' also returns lossOrders and lossTotal for the current filter.
--   Each row also returns classGross / classNet / classHpp / classFee / classHppMissing: the same
--   components as that class profit (kept lines when a sku or brand filter is set, otherwise the
--   whole order). classHppMissing is true when any in-scope line has unit cost NULL or 0.
--   The cause label is NOT chosen here. src/lib/domain/loss-cause.ts is the only classifier.
--
-- loss_analysis(jsonb): same filters and the same class profit as orders_page, for the Rugi panel.
--   Returns loss-order components plus per store+channel and per SKU aggregates (counts, loss,
--   unit HPP, the channel with the biggest SKU loss, and that channel's fee/revenue).
--   It does not pick a cause label and does not compute the safe price; the app does, from these inputs.
--
-- Additive only. create or replace. No tables, batches or sales_lines touched.
-- Do not apply from the app. Apply this file in the usual migration path. The UI shows
-- "Menunggu migrasi 0030" until this file has been applied.

create or replace function public.dashboard_report(p jsonb)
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
  exclude_ppn boolean := coalesce(p->>'excludePpn', '') in ('1', 'true', 't');
  -- Exclude PPN: revenue / 1.11 and HPP without the x1.11 markup. Fees stay as imported.
  ppn_div numeric := case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1.11 else 1 end;
  hpp_mult numeric := case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1 else 1.11 end;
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
      s.sub_total / ppn_div as sub_total,
      s.line_revenue / ppn_div as line_revenue,
      s.line_qty,
      coalesce(br.name, '') as brand_name,
      coalesce(cat.name, '') as category_name,
      nullif(pr.name, '') as master_name,
      case when cost.unit_cost is null then 0 else round(cost.unit_cost * hpp_mult) * s.line_qty end as hpp_line,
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
    select coalesce(array_agg(distinct no_pesanan), '{}'::text[]) as ids from kept
  ),
  sku_fees as (
    select * from public.sku_fee_shares((select ids from fee_ids), true)
  ),
  fee_kept as (
    select sf.no_pesanan, sum(sf.fee) as fee
    from sku_fees sf
    where (sf.no_pesanan, sf.sku) in (select k.no_pesanan, k.sku from kept k)
    group by sf.no_pesanan
  ),
  has_fee as (
    select f.no_pesanan
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from kept)
    group by f.no_pesanan
  ),
  recorded as (
    select no_pesanan
    from public.order_payments
    where deleted_at is null
      and no_pesanan in (select no_pesanan from filtered)
    group by no_pesanan
  ),
  stats as (
    select
      no_pesanan,
      max(channel) as channel,
      max(store_name) as store_name,
      max(status) as status,
      max(order_day) as order_day,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_qty), 0) as qty,
      bool_or(hpp_miss) as miss,
      bool_or(is_mp) as is_mp
    from filtered
    group by no_pesanan
  ),
  stats_fee as (
    select
      s.*,
      coalesce(f.fee, 0) as fee,
      (h.no_pesanan is not null) as has_fee,
      (rec.no_pesanan is not null) as has_payment,
      case when s.is_mp then s.net else 0 end as mp_net,
      case when s.is_mp and h.no_pesanan is not null then s.net else 0 end as mp_covered,
      s.net - s.hpp - coalesce(f.fee, 0) as profit
    from stats s
    left join fee_kept f on f.no_pesanan = s.no_pesanan
    left join has_fee h on h.no_pesanan = s.no_pesanan
    left join recorded rec on rec.no_pesanan = s.no_pesanan
  ),
  alloc_orders as (
    select
      no_pesanan,
      max(channel) as channel,
      max(store_name) as store_name,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp
    from kept
    group by no_pesanan
  ),
  alloc_base as (
    select
      o.store_name as store,
      o.channel,
      coalesce(sum(o.net), 0) as net,
      coalesce(sum(o.hpp), 0) as hpp,
      coalesce(sum(f.fee), 0) as fee
    from alloc_orders o
    left join fee_kept f on f.no_pesanan = o.no_pesanan
    group by o.store_name, o.channel
  ),
  kpis as (
    select
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(line_qty), 0) as qty,
      count(distinct no_pesanan) as orders,
      count(distinct order_day) as days,
      coalesce(sum(hpp_line), 0) as hpp,
      count(distinct sku) filter (where hpp_miss) as missing_skus,
      coalesce((select sum(fee) from stats_fee), 0) as fee,
      coalesce((select sum(mp_net) from stats_fee), 0) as mp_net,
      coalesce((select sum(mp_covered) from stats_fee), 0) as mp_covered
    from filtered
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
      coalesce(sum(gross), 0) as gross,
      coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp,
      coalesce(sum(fee), 0) as fee,
      count(*) as orders
    from stats_fee
    where order_day is not null
    group by 1
  ),
  channels as (
    select channel as key, coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp, coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty, count(*) as orders,
      coalesce(sum(mp_net), 0) as mp_net, coalesce(sum(mp_covered), 0) as mp_covered, bool_or(miss) as miss
    from stats_fee group by channel
  ),
  stores as (
    select store_name as key, coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp, coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty, count(*) as orders,
      coalesce(sum(mp_net), 0) as mp_net, coalesce(sum(mp_covered), 0) as mp_covered, bool_or(miss) as miss
    from stats_fee group by store_name
  ),
  matrix as (
    select store_name as store, channel,
      coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp, coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty, count(*) as orders,
      coalesce(sum(mp_net), 0) as mp_net, coalesce(sum(mp_covered), 0) as mp_covered, bool_or(miss) as miss
    from stats_fee
    group by store_name, channel
  ),
  product_base as (
    select sku, no_pesanan, max(channel) as channel,
      coalesce(max(master_name), max(product_name)) as name,
      max(brand_name) as brand,
      max(category_name) as category,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_line), 0) as hpp,
      coalesce(sum(line_qty), 0) as qty,
      bool_or(hpp_miss) as miss,
      max(status) as status
    from filtered
    group by sku, no_pesanan
  ),
  product_fee as (
    select b.*, coalesce(sf.fee, 0) as fee
    from product_base b
    left join sku_fees sf on sf.no_pesanan = b.no_pesanan and sf.sku = b.sku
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
      select sku, max(name) as name, max(brand) as brand, max(category) as category,
        coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net, coalesce(sum(hpp), 0) as hpp,
        coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty, count(*) as orders, bool_or(miss) as miss
      from product_fee
      group by sku
    ) p
    left join return_sku r on r.sku = p.sku
  ),
  product_channels as (
    select sku, max(name) as name, channel,
      coalesce(sum(qty), 0) as qty,
      coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp,
      coalesce(sum(fee), 0) as fee,
      count(*) as orders,
      bool_or(miss) as miss
    from product_fee
    group by sku, channel
  ),
  top_profit as (
    select sku, max(name) as name,
      coalesce(sum(qty), 0) as qty,
      coalesce(sum(net), 0) as net,
      coalesce(sum(net - hpp - fee), 0) as profit,
      bool_or(miss) as miss
    from product_fee
    group by sku
    order by profit desc
    limit 10
  ),
  brand_rows as (
    select brand as key, coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp, coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty,
      count(distinct no_pesanan) as orders, bool_or(miss) as miss
    from product_fee where brand <> '' group by brand
  ),
  category_rows as (
    select category as key, coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net,
      coalesce(sum(hpp), 0) as hpp, coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty,
      count(distinct no_pesanan) as orders, bool_or(miss) as miss
    from product_fee where category <> '' group by category
  ),
  prov_lines as (
    select province as key, no_pesanan, sum(sub_total) as gross, sum(line_revenue) as net, sum(hpp_line) as hpp, sum(line_qty) as qty
    from filtered group by province, no_pesanan
  ),
  prov_share as (
    select pl.key, pl.no_pesanan, pl.gross, pl.net, pl.hpp, pl.qty,
      coalesce(sf.fee, 0) * case when st.net <> 0 then pl.net / st.net else 1.0 / count(*) over (partition by pl.no_pesanan) end as fee
    from prov_lines pl
    join stats st on st.no_pesanan = pl.no_pesanan
    left join fee_kept sf on sf.no_pesanan = pl.no_pesanan
  ),
  provinces as (
    select key, coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net, coalesce(sum(hpp), 0) as hpp,
      coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty, count(distinct no_pesanan) as orders
    from prov_share group by key
  ),
  city_lines as (
    select city as key, no_pesanan, sum(sub_total) as gross, sum(line_revenue) as net, sum(hpp_line) as hpp, sum(line_qty) as qty
    from filtered group by city, no_pesanan
  ),
  city_share as (
    select cl.key, cl.no_pesanan, cl.gross, cl.net, cl.hpp, cl.qty,
      coalesce(sf.fee, 0) * case when st.net <> 0 then cl.net / st.net else 1.0 / count(*) over (partition by cl.no_pesanan) end as fee
    from city_lines cl
    join stats st on st.no_pesanan = cl.no_pesanan
    left join fee_kept sf on sf.no_pesanan = cl.no_pesanan
  ),
  cities as (
    select key, coalesce(sum(gross), 0) as gross, coalesce(sum(net), 0) as net, coalesce(sum(hpp), 0) as hpp,
      coalesce(sum(fee), 0) as fee, coalesce(sum(qty), 0) as qty, count(distinct no_pesanan) as orders
    from city_share group by key
  ),
  missing as (
    select sku from filtered where hpp_miss group by sku order by sku limit 4
  ),
  loss_stores as (
    select channel, store_name, count(*) as orders, sum(profit) as loss
    from stats_fee
    where profit < 0
    group by channel, store_name
  ),
  unpaid_stores as (
    select channel, store_name, count(*) as orders, sum(net) as net
    from stats_fee
    where not has_fee
      and not has_payment
      and coalesce(net, 0) <> 0
    group by channel, store_name
  ),
  -- One row per order already in stats_fee. Profit is net − hpp − fee. Marketing is not included.
  order_rows as (
    select
      no_pesanan,
      to_char(order_day, 'YYYY-MM-DD') as day,
      coalesce(channel, '') as channel,
      coalesce(store_name, '') as store_name,
      gross,
      net,
      hpp,
      fee,
      profit,
      qty,
      miss,
      has_fee,
      has_payment
    from stats_fee
  ),
  -- Loss orders: order-level profit (net - hpp - fee) below zero, same rows as worstOrders / Master Pesanan "Rugi".
  loss_rows as (
    select * from order_rows where profit < 0
  ),
  loss_sum as (
    select count(*) as orders, coalesce(sum(profit), 0) as loss from loss_rows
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
    'matrix', coalesce((select jsonb_agg(jsonb_build_object(
      'store', store, 'channel', channel, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee,
      'qty', qty, 'orders', orders, 'profit', net - hpp - fee, 'mpNet', mp_net, 'mpCovered', mp_covered, 'miss', miss
    ) order by net desc) from matrix), '[]'::jsonb),
    'allocBase', coalesce((select jsonb_agg(jsonb_build_object(
      'store', store, 'channel', channel, 'net', net, 'hpp', hpp, 'fee', fee
    )) from alloc_base), '[]'::jsonb),
    'products', coalesce((select jsonb_agg(jsonb_build_object(
      'sku', sku, 'key', sku, 'name', name, 'brand', brand, 'category', category,
      'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'miss', miss,
      'returnQty', return_qty, 'returnNet', return_net, 'returnOrders', return_orders
    ) order by net desc) from products), '[]'::jsonb),
    'productChannels', coalesce((select jsonb_agg(jsonb_build_object(
      'sku', sku, 'name', name, 'channel', channel, 'qty', qty, 'net', net, 'hpp', hpp, 'fee', fee,
      'profit', net - hpp - fee, 'orders', orders, 'miss', miss
    ) order by sku, net desc) from product_channels), '[]'::jsonb),
    'topProfit', coalesce((select jsonb_agg(jsonb_build_object(
      'sku', sku, 'name', name, 'qty', qty, 'net', net, 'profit', profit, 'miss', miss
    ) order by profit desc) from top_profit), '[]'::jsonb),
    'brands', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'miss', miss
    ) order by net desc) from brand_rows), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee,
      'qty', qty, 'orders', orders, 'miss', miss
    ) order by net desc) from category_rows), '[]'::jsonb),
    'provinces', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee, 'qty', qty, 'orders', orders
    ) order by net desc) from provinces), '[]'::jsonb),
    'cities', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'gross', gross, 'net', net, 'hpp', hpp, 'fee', fee, 'profit', net - hpp - fee, 'qty', qty, 'orders', orders
    ) order by net desc) from cities), '[]'::jsonb),
    'lossStores', coalesce((select jsonb_agg(jsonb_build_object(
      'channel', channel, 'storeName', store_name, 'orders', orders, 'loss', loss
    ) order by loss asc) from loss_stores), '[]'::jsonb),
    'unpaidStores', coalesce((select jsonb_agg(jsonb_build_object(
      'channel', channel, 'storeName', store_name, 'orders', orders, 'net', net
    ) order by net desc) from unpaid_stores), '[]'::jsonb),

    'topOrders', jsonb_build_object(
      'gross', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by gross desc, no_pesanan)
      from (
        select * from order_rows
        where true
        order by gross desc, no_pesanan
        limit 40
      ) picked
    ), '[]'::jsonb),
      'net', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by net desc, no_pesanan)
      from (
        select * from order_rows
        where true
        order by net desc, no_pesanan
        limit 40
      ) picked
    ), '[]'::jsonb),
      'profit', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by profit desc, no_pesanan)
      from (
        select * from order_rows
        where true
        order by profit desc, no_pesanan
        limit 40
      ) picked
    ), '[]'::jsonb)
    ),
    'worstOrders', jsonb_build_object(
      'gross', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by gross asc, no_pesanan)
      from (
        select * from order_rows
        where true
        order by gross asc, no_pesanan
        limit 40
      ) picked
    ), '[]'::jsonb),
      'net', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by net asc, no_pesanan)
      from (
        select * from order_rows
        where true
        order by net asc, no_pesanan
        limit 40
      ) picked
    ), '[]'::jsonb),
      'profit', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by profit asc, no_pesanan)
      from (
        select * from order_rows
        where true
        order by profit asc, no_pesanan
        limit 40
      ) picked
    ), '[]'::jsonb)
    ),
    'lossOrders', jsonb_build_object(
      'orders', (select orders from loss_sum),
      'loss', (select loss from loss_sum),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
          'noPesanan', no_pesanan,
          'day', day,
          'channel', channel,
          'storeName', store_name,
          'gross', gross,
          'net', net,
          'hpp', hpp,
          'fee', fee,
          'profit', profit,
          'qty', qty,
          'miss', miss
        ) order by profit asc, no_pesanan)
        from (
          select * from loss_rows
          order by profit asc, no_pesanan
          limit 40
        ) picked
      ), '[]'::jsonb)
    ),
    'unpaidOrders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'noPesanan', no_pesanan,
        'day', day,
        'channel', channel,
        'storeName', store_name,
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'qty', qty,
        'miss', miss
      ) order by net desc, no_pesanan)
      from (
        select * from order_rows
        where not has_fee and not has_payment and coalesce(net, 0) <> 0
        order by net desc, no_pesanan
        limit 20
      ) picked
    ), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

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
  exclude_ppn boolean := coalesce(p->>'excludePpn', '') in ('1', 'true', 't');
  -- Exclude PPN: revenue / 1.11 and HPP without the x1.11 markup. Fees stay as imported.
  ppn_div numeric := case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1.11 else 1 end;
  hpp_mult numeric := case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1 else 1.11 end;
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
      s.sub_total / ppn_div as sub_total,
      s.line_revenue / ppn_div as line_revenue,
      s.line_qty,
      coalesce(br.name, '') as brand_name,
      coalesce(cat.name, '') as category_name,
      nullif(pr.name, '') as master_name,
      case when cost.unit_cost is null then 0 else round(cost.unit_cost * hpp_mult) * s.line_qty end as hpp_line,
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

create or replace function public.orders_page(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
set work_mem = '32MB'
as $function$
  with bounds_raw as (
    select
      coalesce(nullif(p->>'from', '')::date, nullif(p->>'day', '')::date, date '0001-01-01') as dfrom,
      coalesce(nullif(p->>'to', '')::date, nullif(p->>'day', '')::date, date '9999-12-31') as dto,
      lower(btrim(coalesce(p->>'q', ''))) as q,
      least(greatest(coalesce((case when p->>'page' ~ '^[0-9]{1,9}$' then p->>'page' else '0' end)::bigint, 0), 0), 100000000) as page_no,
      least(greatest(coalesce((p->>'pageSize')::integer, 25), 1), 2000) as size,
      coalesce(nullif(p->>'dataStatus', ''), 'active') as data_status,
      coalesce(p->>'sync', '') as sync_mode,
      coalesce(p->>'excludeReturns', '') in ('1', 'true', 't') as exclude_returns,
      coalesce(p->>'excludeCancelled', '') in ('1', 'true', 't') as exclude_cancelled,
      coalesce(p->>'excludePpn', '') in ('1', 'true', 't') as exclude_ppn,
      (coalesce(jsonb_array_length(p->'brands'), 0) > 0 or coalesce(jsonb_array_length(p->'skus'), 0) > 0) as scoped_filter,
      case
        when coalesce(p->>'payment', '') in ('paid', 'unpaid', 'paid_selisih') then p->>'payment'
        when coalesce(p->>'unpaid', '') in ('1', 'true', 't') then 'unpaid'
        else ''
      end as payment,
      case
        when coalesce(p->>'special', '') in ('profit', 'loss', 'zero', 'hppMissing') then p->>'special'
        when coalesce(p->>'loss', '') in ('1', 'true', 't') then 'loss'
        else ''
      end as special,
      case
        when coalesce(p->>'sort', '') = '' then 'day'
        when coalesce(p->>'sort', '') = 'profit' then 'profit'
        when left(coalesce(p->>'sort', ''), 1) = '-' then split_part(substring(p->>'sort' from 2), ',', 1)
        else split_part(coalesce(p->>'sort', ''), ',', 1)
      end as raw_key,
      case
        when coalesce(p->>'sort', '') = '' then true
        when coalesce(p->>'sort', '') = 'profit' then false
        when left(coalesce(p->>'sort', ''), 1) = '-' then true
        else false
      end as raw_desc
  ),
  bounds_sorted as (
    select
      *,
      case
        when raw_key in (
          'noPesanan', 'day', 'channel', 'store', 'sku', 'qty', 'paymentStatus', 'paidAt', 'sync',
          'syncedAt', 'dataStatus', 'status', 'revenue', 'gross', 'hpp', 'feeProduk', 'orderFee', 'profitProduk', 'profit',
          'pctHpp', 'pctFeeProduk', 'pctFee', 'pctProfit', 'province', 'city'
        ) then raw_key
        else 'day'
      end as sort_key,
      case
        when raw_key in (
          'noPesanan', 'day', 'channel', 'store', 'sku', 'qty', 'paymentStatus', 'paidAt', 'sync',
          'syncedAt', 'dataStatus', 'status', 'revenue', 'gross', 'hpp', 'feeProduk', 'orderFee', 'profitProduk', 'profit',
          'pctHpp', 'pctFeeProduk', 'pctFee', 'pctProfit', 'province', 'city'
        ) then raw_desc
        else true
      end as sort_desc
    from bounds_raw
  ),
  -- fast: no order-level filter and the sort key is known before fees/payments are computed.
  -- Then total/orders/ranking come from base alone, and fees, payments and profit are only
  -- computed for the orders on the requested page.
  bounds as (
    select
      *,
      (payment = '' and special = '' and sort_key not in ('paymentStatus', 'paidAt', 'feeProduk', 'orderFee', 'profitProduk', 'profit', 'pctFeeProduk', 'pctFee', 'pctProfit')) as fast,
      case when exclude_ppn then 1.11 else 1 end as ppn_div,
      case when exclude_ppn then 1 else 1.11 end as hpp_mult
    from bounds_sorted
  ),
  base_raw as (
    select
      s.line_id, s.version_id, s.no_pesanan, s.tanggal, s.order_day, s.channel, s.store_name,
      s.sku, s.product_name, s.line_qty, s.unit_price / b.ppn_div as unit_price, s.sub_total / b.ppn_div as sub_total, s.total_nilai_pesanan,
      s.total_diskon / b.ppn_div as total_diskon, s.unit_diskon / b.ppn_div as unit_diskon, s.revenue_per_unit / b.ppn_div as revenue_per_unit, s.line_revenue / b.ppn_div as line_revenue, s.customer_name,
      s.customer_code, s.province, s.city, s.kurir, s.status,
      s.data_status, s.content_updated_at, s.return_case, s.parent_no_pesanan, s.loss_sibling,
      st.synced_at, st.last_sync_status, st.accurate_id,
      ov.source as order_source,
      b.hpp_mult
    from public.v_order_lines_master s
    left join public.order_versions ov on ov.id = s.version_id
    left join public.sync_states st on st.no_pesanan = s.no_pesanan
    left join public.products pr on pr.sku = s.sku
    left join public.brands br on br.id = pr.brand_id
    cross join bounds b
    where s.order_day between b.dfrom and b.dto
      and (b.data_status = 'all' or s.data_status = b.data_status)
      and (
        coalesce(jsonb_array_length(p->'statuses'), 0) = 0
        or s.status in (select jsonb_array_elements_text(p->'statuses'))
      )
      and (
        coalesce(jsonb_array_length(p->'channels'), 0) = 0
        or s.channel in (select jsonb_array_elements_text(p->'channels'))
      )
      and (
        coalesce(jsonb_array_length(p->'stores'), 0) = 0
        or s.store_name in (select jsonb_array_elements_text(p->'stores'))
      )
      and (
        coalesce(jsonb_array_length(p->'provinces'), 0) = 0
        or s.province in (select jsonb_array_elements_text(p->'provinces'))
      )
      and (
        coalesce(jsonb_array_length(p->'cities'), 0) = 0
        or s.city in (select jsonb_array_elements_text(p->'cities'))
      )
      and (
        coalesce(jsonb_array_length(p->'brands'), 0) = 0
        or coalesce(br.name, '') in (select jsonb_array_elements_text(p->'brands'))
      )
      and (
        coalesce(jsonb_array_length(p->'skus'), 0) = 0
        or s.sku in (select jsonb_array_elements_text(p->'skus'))
      )
      and (
        b.sync_mode = ''
        or (
          b.sync_mode = 'need'
          and s.data_status <> 'deleted'
          and (st.synced_at is null or s.content_updated_at > st.synced_at)
        )
        or (
          b.sync_mode = 'done'
          and st.synced_at is not null
          and (s.content_updated_at is null or s.content_updated_at <= st.synced_at)
        )
      )
      and (
        b.q = ''
        or strpos(lower(concat_ws(' ', s.no_pesanan, s.sku, s.product_name, s.customer_name, s.store_name, s.city, s.channel)), b.q) > 0
      )
      and (
        not b.exclude_returns
        or upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
      )
      and (
        not b.exclude_cancelled
        or not (
          upper(btrim(coalesce(s.status, ''))) like 'CANCEL%'
        )
      )
  ),
  order_set as (
    select distinct no_pesanan from base_raw
  ),
  -- effective_product_cost only depends on the month of the date, so look it up once per (sku, month)
  -- instead of once per line (twice per line in 0019).
  base_costs as (
    select k.sku, k.cost_month, c.unit_cost, c.carried
    from (
      select distinct sku, date_trunc('month', order_day)::date as cost_month
      from base_raw
      where sku is not null and order_day is not null
    ) k
    left join lateral public.effective_product_cost(k.sku, k.cost_month) c on true
  ),
  fast_src as (
    select
      r.line_id, r.no_pesanan, r.order_day, r.channel, r.store_name, r.sku, r.line_qty, r.synced_at,
      r.data_status, r.status, r.line_revenue, r.sub_total, r.province, r.city,
      case when c.unit_cost is null then 0 else round(c.unit_cost * r.hpp_mult) * r.line_qty end as hpp_amt,
      case
        when r.data_status <> 'deleted' and (r.synced_at is null or r.content_updated_at > r.synced_at) then 1
        else 0
      end as sync_rank
    from base_raw r
    cross join bounds b
    left join base_costs c on c.sku = r.sku and c.cost_month = date_trunc('month', r.order_day)::date
    where b.fast
  ),
  fast_rank as (
    select x.line_id, x.no_pesanan, row_number() over (
      order by
        case when b.sort_key = 'noPesanan' and not b.sort_desc then x.no_pesanan end asc nulls last,
        case when b.sort_key = 'noPesanan' and b.sort_desc then x.no_pesanan end desc nulls last,
        case when b.sort_key = 'day' and not b.sort_desc then x.order_day end asc nulls last,
        case when b.sort_key = 'day' and b.sort_desc then x.order_day end desc nulls last,
        case when b.sort_key = 'channel' and not b.sort_desc then x.channel end asc nulls last,
        case when b.sort_key = 'channel' and b.sort_desc then x.channel end desc nulls last,
        case when b.sort_key = 'store' and not b.sort_desc then x.store_name end asc nulls last,
        case when b.sort_key = 'store' and b.sort_desc then x.store_name end desc nulls last,
        case when b.sort_key = 'sku' and not b.sort_desc then x.sku end asc nulls last,
        case when b.sort_key = 'sku' and b.sort_desc then x.sku end desc nulls last,
        case when b.sort_key = 'qty' and not b.sort_desc then x.line_qty end asc nulls last,
        case when b.sort_key = 'qty' and b.sort_desc then x.line_qty end desc nulls last,
        case when b.sort_key = 'sync' and not b.sort_desc then x.sync_rank end asc nulls last,
        case when b.sort_key = 'sync' and b.sort_desc then x.sync_rank end desc nulls last,
        case when b.sort_key = 'syncedAt' and not b.sort_desc then x.synced_at end asc nulls last,
        case when b.sort_key = 'syncedAt' and b.sort_desc then x.synced_at end desc nulls last,
        case when b.sort_key = 'dataStatus' and not b.sort_desc then x.data_status end asc nulls last,
        case when b.sort_key = 'dataStatus' and b.sort_desc then x.data_status end desc nulls last,
        case when b.sort_key = 'status' and not b.sort_desc then x.status end asc nulls last,
        case when b.sort_key = 'status' and b.sort_desc then x.status end desc nulls last,
        case when b.sort_key = 'revenue' and not b.sort_desc then x.line_revenue end asc nulls last,
        case when b.sort_key = 'revenue' and b.sort_desc then x.line_revenue end desc nulls last,
        case when b.sort_key = 'gross' and not b.sort_desc then x.sub_total end asc nulls last,
        case when b.sort_key = 'gross' and b.sort_desc then x.sub_total end desc nulls last,
        case when b.sort_key = 'hpp' and not b.sort_desc then x.hpp_amt end asc nulls last,
        case when b.sort_key = 'hpp' and b.sort_desc then x.hpp_amt end desc nulls last,
        case when b.sort_key = 'pctHpp' and not b.sort_desc then x.pct_hpp end asc nulls last,
        case when b.sort_key = 'pctHpp' and b.sort_desc then x.pct_hpp end desc nulls last,
        case when b.sort_key = 'province' and not b.sort_desc then x.province end asc nulls last,
        case when b.sort_key = 'province' and b.sort_desc then x.province end desc nulls last,
        case when b.sort_key = 'city' and not b.sort_desc then x.city end asc nulls last,
        case when b.sort_key = 'city' and b.sort_desc then x.city end desc nulls last,
        x.no_pesanan asc,
        x.line_id asc
    ) as sort_rank
    from (
      select s.*, case when s.line_revenue = 0 then null else s.hpp_amt / s.line_revenue * 100 end as pct_hpp
      from fast_src s
    ) x
    cross join bounds b
  ),
  scope_orders as (
    select distinct fr.no_pesanan
    from fast_rank fr
    cross join bounds b
    where b.fast
      and fr.sort_rank > b.page_no * b.size
      and fr.sort_rank <= b.page_no * b.size + b.size
    union
    select o.no_pesanan
    from order_set o
    cross join bounds b
    where not b.fast
  ),
  all_lines as (
    select s.no_pesanan, s.sku, s.line_qty, s.line_revenue / b.ppn_div as line_revenue, s.sub_total / b.ppn_div as sub_total, s.status, date_trunc('month', s.order_day)::date as cost_month, b.hpp_mult
    from public.v_order_lines_master s
    cross join bounds b
    where s.no_pesanan in (select no_pesanan from scope_orders)
      and (b.data_status = 'all' or s.data_status = b.data_status)
  ),
  -- Lines of the same orders that a line-level filter (q, sku, brand) left out of base.
  costs as (
    select sku, cost_month, unit_cost, carried from base_costs
    union all
    select k.sku, k.cost_month, c.unit_cost, c.carried
    from (
      select distinct sku, cost_month from all_lines where sku is not null and cost_month is not null
      except
      select sku, cost_month from base_costs
    ) k
    left join lateral public.effective_product_cost(k.sku, k.cost_month) c on true
  ),
  base as (
    select
      r.*,
      c.unit_cost as hpp,
      coalesce(c.carried, false) as hpp_carried,
      (c.unit_cost is null) as hpp_missing,
      case when c.unit_cost is null then 0 else round(c.unit_cost * r.hpp_mult) * r.line_qty end as hpp_amt
    from base_raw r
    left join base_costs c on c.sku = r.sku and c.cost_month = date_trunc('month', r.order_day)::date
  ),
  ids as (
    select coalesce(array_agg(no_pesanan), '{}'::text[]) as ids from scope_orders
  ),
  sku_fees as (
    select * from public.sku_fee_shares((select ids from ids), true)
  ),
  raw_fee as (
    select f.no_pesanan,
      coalesce(sum(f.amount_rp) filter (
        where f.reduces_profit
          and (
            strpos(lower(coalesce(f.fee_name_original, '')), 'gmv') = 0
            or regexp_replace(lower(btrim(coalesce(f.fee_name_original, ''))), '\s+', ' ', 'g') not in ('biaya iklan gmv max', 'voucher gmv max')
          )
      ), 0) as fee,
      count(*) > 0 as has_fee,
      max(i.created_at) as imported_at
    from public.order_fees f
    left join public.fee_imports i on i.id = f.import_id
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from scope_orders)
    group by f.no_pesanan
  ),
  raw_pay as (
    select no_pesanan,
      sum(amount_rp) as amount,
      max(paid_at) as paid_at
    from public.order_payments
    where deleted_at is null
      and no_pesanan in (select no_pesanan from scope_orders)
    group by no_pesanan
  ),
  lined as (
    select
      b.*,
      coalesce(sf.fee, 0) as sku_fee,
      sum(b.line_revenue) over (partition by b.no_pesanan, b.sku) as sku_revenue,
      count(*) over (partition by b.no_pesanan, b.sku) as sku_lines
    from base b
    left join sku_fees sf on sf.no_pesanan = b.no_pesanan and sf.sku = b.sku
    where b.no_pesanan in (select no_pesanan from scope_orders)
  ),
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
  order_lines_all as (
    select
      a.no_pesanan,
      a.line_revenue,
      a.sub_total,
      a.status,
      c.unit_cost,
      case when c.unit_cost is null then 0 else round(c.unit_cost * a.hpp_mult) * a.line_qty end as hpp_amt
    from all_lines a
    left join costs c on c.sku = a.sku and c.cost_month = a.cost_month
  ),
  order_profit as (
    select
      a.no_pesanan,
      coalesce(sum(a.sub_total), 0) as gross,
      sum(a.line_revenue) as net,
      sum(a.hpp_amt) as hpp,
      bool_or(a.unit_cost is null or a.unit_cost = 0) as hpp_gap,
      coalesce(max(r.fee), 0) as order_fee,
      sum(a.line_revenue) - sum(a.hpp_amt) - coalesce(max(r.fee), 0) as profit,
      coalesce(bool_or(r.has_fee), false) as has_fee,
      max(pay.amount) as pay_amount,
      max(pay.paid_at) as pay_at,
      max(r.imported_at) as imported_at,
      bool_or(upper(btrim(coalesce(a.status, ''))) like 'CANCEL%') as cancelled
    from order_lines_all a
    left join raw_fee r on r.no_pesanan = a.no_pesanan
    left join raw_pay pay on pay.no_pesanan = a.no_pesanan
    group by a.no_pesanan
  ),
  order_status as (
    select
      op.*,
      case
        when op.pay_amount is not null and abs(op.pay_amount - op.net) > 1 then 'paid_selisih'
        when op.has_fee or op.pay_amount is not null then 'paid'
        when not op.cancelled and op.net <> 0 then 'unpaid'
        else null
      end as payment_status,
      case
        when op.pay_at is not null then op.pay_at
        else op.imported_at::date
      end as paid_on,
      case
        when op.pay_at is not null then 'payment'
        when op.imported_at is not null then 'settlement'
        else null
      end as paid_source,
      case
        when op.has_fee then 'settlement'
        when op.pay_amount is not null then 'manual'
        else null
      end as paid_via
    from order_profit op
  ),
  -- Profit of the lines the filters kept. With a sku/brand filter this is what the dashboard
  -- counts for the order (it only sees the filtered lines); otherwise it is the whole order.
  -- hpp is the unit cost. hpp_gap is unit cost NULL or 0, which the cause treats as HPP belum lengkap.
  scoped_profit as (
    select
      no_pesanan,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_amt), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      bool_or(hpp is null or hpp = 0) as hpp_gap,
      sum(line_revenue - hpp_amt - line_fee) as profit
    from priced
    group by no_pesanan
  ),
  filtered as (
    select
      pr.*,
      os.profit as order_profit,
      (case when b.scoped_filter then sp.profit else os.profit end) as class_profit,
      (case when b.scoped_filter then coalesce(sp.gross, 0) else os.gross end) as class_gross,
      (case when b.scoped_filter then coalesce(sp.net, 0) else os.net end) as class_net,
      (case when b.scoped_filter then coalesce(sp.hpp, 0) else os.hpp end) as class_hpp,
      (case when b.scoped_filter then coalesce(sp.fee, 0) else os.order_fee end) as class_fee,
      (case when b.scoped_filter then coalesce(sp.hpp_gap, false) else coalesce(os.hpp_gap, false) end) as class_hpp_gap,
      os.net as order_revenue,
      os.order_fee,
      os.payment_status,
      os.paid_on,
      os.paid_source,
      os.paid_via,
      pr.line_revenue - pr.hpp_amt - pr.line_fee as profit_produk,
      case when pr.line_revenue = 0 then null else pr.hpp_amt / pr.line_revenue * 100 end as pct_hpp,
      case when pr.line_revenue = 0 then null else pr.line_fee / pr.line_revenue * 100 end as pct_fee_produk,
      case when os.net = 0 then null else os.order_fee / os.net * 100 end as pct_fee,
      case when pr.line_revenue = 0 then null else (pr.line_revenue - pr.hpp_amt - pr.line_fee) / pr.line_revenue * 100 end as pct_profit,
      case
        when pr.data_status <> 'deleted' and (pr.synced_at is null or pr.content_updated_at > pr.synced_at) then 1
        else 0
      end as sync_rank
    from priced pr
    join order_status os on os.no_pesanan = pr.no_pesanan
    left join scoped_profit sp on sp.no_pesanan = pr.no_pesanan
    cross join bounds b
    where (b.payment = '' or os.payment_status = b.payment)
      and (
        b.special = ''
        or (b.special = 'profit' and (case when b.scoped_filter then sp.profit else os.profit end) > 0)
        or (b.special = 'loss' and (case when b.scoped_filter then sp.profit else os.profit end) < 0 and not os.cancelled)
        or (b.special = 'zero' and (case when b.scoped_filter then sp.profit else os.profit end) = 0)
        or (b.special = 'hppMissing' and pr.hpp_missing)
      )
  ),
  ranked as (
    select f.*, case when b.fast then fr.sort_rank else row_number() over (
      order by
        case when b.sort_key = 'noPesanan' and not b.sort_desc then f.no_pesanan end asc nulls last,
        case when b.sort_key = 'noPesanan' and b.sort_desc then f.no_pesanan end desc nulls last,
        case when b.sort_key = 'day' and not b.sort_desc then f.order_day end asc nulls last,
        case when b.sort_key = 'day' and b.sort_desc then f.order_day end desc nulls last,
        case when b.sort_key = 'channel' and not b.sort_desc then f.channel end asc nulls last,
        case when b.sort_key = 'channel' and b.sort_desc then f.channel end desc nulls last,
        case when b.sort_key = 'store' and not b.sort_desc then f.store_name end asc nulls last,
        case when b.sort_key = 'store' and b.sort_desc then f.store_name end desc nulls last,
        case when b.sort_key = 'sku' and not b.sort_desc then f.sku end asc nulls last,
        case when b.sort_key = 'sku' and b.sort_desc then f.sku end desc nulls last,
        case when b.sort_key = 'qty' and not b.sort_desc then f.line_qty end asc nulls last,
        case when b.sort_key = 'qty' and b.sort_desc then f.line_qty end desc nulls last,
        case when b.sort_key = 'paymentStatus' and not b.sort_desc then f.payment_status end asc nulls last,
        case when b.sort_key = 'paymentStatus' and b.sort_desc then f.payment_status end desc nulls last,
        case when b.sort_key = 'paidAt' and not b.sort_desc then f.paid_on end asc nulls last,
        case when b.sort_key = 'paidAt' and b.sort_desc then f.paid_on end desc nulls last,
        case when b.sort_key = 'sync' and not b.sort_desc then f.sync_rank end asc nulls last,
        case when b.sort_key = 'sync' and b.sort_desc then f.sync_rank end desc nulls last,
        case when b.sort_key = 'syncedAt' and not b.sort_desc then f.synced_at end asc nulls last,
        case when b.sort_key = 'syncedAt' and b.sort_desc then f.synced_at end desc nulls last,
        case when b.sort_key = 'dataStatus' and not b.sort_desc then f.data_status end asc nulls last,
        case when b.sort_key = 'dataStatus' and b.sort_desc then f.data_status end desc nulls last,
        case when b.sort_key = 'status' and not b.sort_desc then f.status end asc nulls last,
        case when b.sort_key = 'status' and b.sort_desc then f.status end desc nulls last,
        case when b.sort_key = 'revenue' and not b.sort_desc then f.line_revenue end asc nulls last,
        case when b.sort_key = 'revenue' and b.sort_desc then f.line_revenue end desc nulls last,
        case when b.sort_key = 'gross' and not b.sort_desc then f.sub_total end asc nulls last,
        case when b.sort_key = 'gross' and b.sort_desc then f.sub_total end desc nulls last,
        case when b.sort_key = 'hpp' and not b.sort_desc then f.hpp_amt end asc nulls last,
        case when b.sort_key = 'hpp' and b.sort_desc then f.hpp_amt end desc nulls last,
        case when b.sort_key = 'feeProduk' and not b.sort_desc then f.line_fee end asc nulls last,
        case when b.sort_key = 'feeProduk' and b.sort_desc then f.line_fee end desc nulls last,
        case when b.sort_key = 'orderFee' and not b.sort_desc then f.order_fee end asc nulls last,
        case when b.sort_key = 'orderFee' and b.sort_desc then f.order_fee end desc nulls last,
        case when b.sort_key = 'profitProduk' and not b.sort_desc then f.profit_produk end asc nulls last,
        case when b.sort_key = 'profitProduk' and b.sort_desc then f.profit_produk end desc nulls last,
        case when b.sort_key = 'profit' and not b.sort_desc then f.order_profit end asc nulls last,
        case when b.sort_key = 'profit' and b.sort_desc then f.order_profit end desc nulls last,
        case when b.sort_key = 'pctHpp' and not b.sort_desc then f.pct_hpp end asc nulls last,
        case when b.sort_key = 'pctHpp' and b.sort_desc then f.pct_hpp end desc nulls last,
        case when b.sort_key = 'pctFeeProduk' and not b.sort_desc then f.pct_fee_produk end asc nulls last,
        case when b.sort_key = 'pctFeeProduk' and b.sort_desc then f.pct_fee_produk end desc nulls last,
        case when b.sort_key = 'pctFee' and not b.sort_desc then f.pct_fee end asc nulls last,
        case when b.sort_key = 'pctFee' and b.sort_desc then f.pct_fee end desc nulls last,
        case when b.sort_key = 'pctProfit' and not b.sort_desc then f.pct_profit end asc nulls last,
        case when b.sort_key = 'pctProfit' and b.sort_desc then f.pct_profit end desc nulls last,
        case when b.sort_key = 'province' and not b.sort_desc then f.province end asc nulls last,
        case when b.sort_key = 'province' and b.sort_desc then f.province end desc nulls last,
        case when b.sort_key = 'city' and not b.sort_desc then f.city end asc nulls last,
        case when b.sort_key = 'city' and b.sort_desc then f.city end desc nulls last,
        f.no_pesanan asc,
        f.line_id asc
    ) end as sort_rank
    from filtered f
    cross join bounds b
    left join fast_rank fr on fr.line_id = f.line_id
  ),
  counted as (
    select
      case when (select fast from bounds) then (select count(*) from base_raw) else (select count(*) from filtered) end as total,
      case when (select fast from bounds) then (select count(distinct no_pesanan) from base_raw) else (select count(distinct no_pesanan) from filtered) end as orders
  )
  select jsonb_build_object(
    'contract', '0019',
    'total', coalesce((select total from counted), 0),
    'orders', coalesce((select orders from counted), 0),
    'lossOrders', case when (select special from bounds) = 'loss' then (select count(distinct no_pesanan) from filtered) end,
    'lossTotal', case when (select special from bounds) = 'loss' then (
      select coalesce(sum(x.cp), 0) from (select distinct on (no_pesanan) class_profit as cp from filtered order by no_pesanan) x
    ) end,
    'page', (select page_no from bounds),
    'pages', greatest(1, ceil(coalesce((select total from counted), 0)::numeric / (select size from bounds))),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'lineId', line_id,
        'versionId', version_id,
        'noPesanan', no_pesanan,
        'tanggal', to_char(tanggal at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'),
        'day', to_char(order_day, 'YYYY-MM-DD'),
        'channel', channel,
        'storeName', store_name,
        'sku', sku,
        'productName', product_name,
        'qty', line_qty,
        'unitPrice', unit_price,
        'subTotal', sub_total,
        'totalNilaiPesanan', total_nilai_pesanan,
        'totalDiskon', total_diskon,
        'unitDiskon', unit_diskon,
        'revenuePerUnit', revenue_per_unit,
        'revenue', line_revenue,
        'customerName', customer_name,
        'customerCode', customer_code,
        'province', province,
        'city', city,
        'kurir', kurir,
        'status', status,
        'hpp', hpp,
        'hppAmount', hpp_amt,
        'hppCarried', hpp_carried,
        'hppMissing', hpp_missing,
        'feeProduk', line_fee,
        'orderFee', order_fee,
        'fee', order_fee,
        'profitProduk', profit_produk,
        'grossProfit', profit_produk,
        'profit', order_profit,
        'orderProfit', order_profit
      )
      -- jsonb_build_object takes at most 100 arguments, so the 5 cause components are merged with ||.
      || jsonb_build_object(
        'classGross', class_gross,
        'classNet', class_net,
        'classHpp', class_hpp,
        'classFee', class_fee,
        'classHppMissing', class_hpp_gap,
        'pctHpp', pct_hpp,
        'pctFeeProduk', pct_fee_produk,
        'pctFee', pct_fee,
        'pctProfit', pct_profit,
        'paymentStatus', payment_status,
        'paidVia', paid_via,
        'paidAt', to_char(paid_on, 'YYYY-MM-DD'),
        'paidAtSource', paid_source,
        'dataStatus', data_status,
        'contentUpdatedAt', to_char(content_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        'returnCase', return_case,
        'parentNoPesanan', parent_no_pesanan,
        'lossSibling', loss_sibling,
        'syncedAt', to_char(synced_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        'synced', (last_sync_status = 'tersinkron' or coalesce(accurate_id, '') <> ''),
        'source', order_source
      ) order by sort_rank)
      from (
        select r.* from ranked r
        cross join bounds b
        where not b.fast
          or (r.sort_rank > b.page_no * b.size and r.sort_rank <= b.page_no * b.size + b.size)
        order by r.sort_rank
        offset (case when (select fast from bounds) then 0 else (select page_no from bounds) * (select size from bounds) end)
        limit (select size from bounds)
      ) page_rows
    ), '[]'::jsonb)
  );
$function$;

-- Loss analysis for the Rugi panel. Same filters and the same class profit as orders_page above.
-- Class profit = revenue − HPP − platform fees. With a sku or brand filter that is the kept lines
-- (line fee shares); otherwise it is the whole order (order fee). Exclude PPN divides revenue and
-- gross by 1.11 and uses round(unit_cost) × qty with no ×1.11. Fees are not adjusted.
-- A loss order has that profit < 0 and is not cancelled.
-- HPP belum lengkap (classHppMissing) is unit cost NULL or 0 on any in-scope line.
-- The cause label and the safe selling price are applied in src/lib/domain/loss-cause.ts.
-- Per SKU, channel is the one with the most negative line profit, and feeRatio is that channel's
-- Σ class fee / Σ class revenue over non-cancelled orders in this filter (all orders if every
-- order is cancelled). unitHpp is Σ HPP / Σ qty on lines with a real unit cost, same population.
-- allOrders on a group includes cancelled orders. lossOrders does not.
create or replace function public.loss_analysis(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
set work_mem = '32MB'
as $function$
  with bounds as (
    select
      coalesce(nullif(p->>'from', '')::date, nullif(p->>'day', '')::date, date '0001-01-01') as dfrom,
      coalesce(nullif(p->>'to', '')::date, nullif(p->>'day', '')::date, date '9999-12-31') as dto,
      lower(btrim(coalesce(p->>'q', ''))) as q,
      coalesce(nullif(p->>'dataStatus', ''), 'active') as data_status,
      coalesce(p->>'sync', '') as sync_mode,
      coalesce(p->>'excludeReturns', '') in ('1', 'true', 't') as exclude_returns,
      coalesce(p->>'excludeCancelled', '') in ('1', 'true', 't') as exclude_cancelled,
      (coalesce(jsonb_array_length(p->'brands'), 0) > 0 or coalesce(jsonb_array_length(p->'skus'), 0) > 0) as scoped_filter,
      case
        when coalesce(p->>'payment', '') in ('paid', 'unpaid', 'paid_selisih') then p->>'payment'
        when coalesce(p->>'unpaid', '') in ('1', 'true', 't') then 'unpaid'
        else ''
      end as payment,
      case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1.11 else 1 end as ppn_div,
      case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1 else 1.11 end as hpp_mult
  ),
  base_raw as (
    select
      s.no_pesanan, s.order_day, s.channel, s.store_name, s.sku, s.product_name, s.line_qty,
      s.sub_total / b.ppn_div as sub_total,
      s.line_revenue / b.ppn_div as line_revenue,
      s.status,
      b.hpp_mult
    from public.v_order_lines_master s
    left join public.sync_states st on st.no_pesanan = s.no_pesanan
    left join public.products pr on pr.sku = s.sku
    left join public.brands br on br.id = pr.brand_id
    cross join bounds b
    where s.order_day between b.dfrom and b.dto
      and (b.data_status = 'all' or s.data_status = b.data_status)
      and (
        coalesce(jsonb_array_length(p->'statuses'), 0) = 0
        or s.status in (select jsonb_array_elements_text(p->'statuses'))
      )
      and (
        coalesce(jsonb_array_length(p->'channels'), 0) = 0
        or s.channel in (select jsonb_array_elements_text(p->'channels'))
      )
      and (
        coalesce(jsonb_array_length(p->'stores'), 0) = 0
        or s.store_name in (select jsonb_array_elements_text(p->'stores'))
      )
      and (
        coalesce(jsonb_array_length(p->'provinces'), 0) = 0
        or s.province in (select jsonb_array_elements_text(p->'provinces'))
      )
      and (
        coalesce(jsonb_array_length(p->'cities'), 0) = 0
        or s.city in (select jsonb_array_elements_text(p->'cities'))
      )
      and (
        coalesce(jsonb_array_length(p->'brands'), 0) = 0
        or coalesce(br.name, '') in (select jsonb_array_elements_text(p->'brands'))
      )
      and (
        coalesce(jsonb_array_length(p->'skus'), 0) = 0
        or s.sku in (select jsonb_array_elements_text(p->'skus'))
      )
      and (
        b.sync_mode = ''
        or (
          b.sync_mode = 'need'
          and s.data_status <> 'deleted'
          and (st.synced_at is null or s.content_updated_at > st.synced_at)
        )
        or (
          b.sync_mode = 'done'
          and st.synced_at is not null
          and (s.content_updated_at is null or s.content_updated_at <= st.synced_at)
        )
      )
      and (
        b.q = ''
        or strpos(lower(concat_ws(' ', s.no_pesanan, s.sku, s.product_name, s.customer_name, s.store_name, s.city, s.channel)), b.q) > 0
      )
      and (
        not b.exclude_returns
        or upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
      )
      and (
        not b.exclude_cancelled
        or not (upper(btrim(coalesce(s.status, ''))) like 'CANCEL%')
      )
  ),
  order_set as (
    select distinct no_pesanan from base_raw
  ),
  all_lines as (
    select
      s.no_pesanan, s.sku, s.line_qty,
      s.line_revenue / b.ppn_div as line_revenue,
      s.sub_total / b.ppn_div as sub_total,
      s.status,
      date_trunc('month', s.order_day)::date as cost_month,
      b.hpp_mult
    from public.v_order_lines_master s
    cross join bounds b
    where s.no_pesanan in (select no_pesanan from order_set)
      and (b.data_status = 'all' or s.data_status = b.data_status)
  ),
  costs as (
    select k.sku, k.cost_month, c.unit_cost
    from (
      select distinct sku, date_trunc('month', order_day)::date as cost_month
      from base_raw
      where sku is not null and order_day is not null
      union
      select distinct sku, cost_month from all_lines
      where sku is not null and cost_month is not null
    ) k
    left join lateral public.effective_product_cost(k.sku, k.cost_month) c on true
  ),
  base as (
    select
      r.no_pesanan, r.channel, r.store_name, r.sku, r.product_name, r.line_qty, r.sub_total, r.line_revenue,
      c.unit_cost,
      case when c.unit_cost is null then 0 else round(c.unit_cost * r.hpp_mult) * r.line_qty end as hpp_amt
    from base_raw r
    left join costs c on c.sku = r.sku and c.cost_month = date_trunc('month', r.order_day)::date
  ),
  ids as (
    select coalesce(array_agg(no_pesanan), '{}'::text[]) as ids from order_set
  ),
  sku_fees as (
    select * from public.sku_fee_shares((select ids from ids), true)
  ),
  raw_fee as (
    select f.no_pesanan,
      coalesce(sum(f.amount_rp) filter (
        where f.reduces_profit
          and (
            strpos(lower(coalesce(f.fee_name_original, '')), 'gmv') = 0
            or regexp_replace(lower(btrim(coalesce(f.fee_name_original, ''))), '\s+', ' ', 'g') not in ('biaya iklan gmv max', 'voucher gmv max')
          )
      ), 0) as fee,
      count(*) > 0 as has_fee
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from order_set)
    group by f.no_pesanan
  ),
  raw_pay as (
    select no_pesanan, sum(amount_rp) as amount
    from public.order_payments
    where deleted_at is null
      and no_pesanan in (select no_pesanan from order_set)
    group by no_pesanan
  ),
  lined as (
    select
      b.*,
      coalesce(sf.fee, 0) as sku_fee,
      sum(b.line_revenue) over (partition by b.no_pesanan, b.sku) as sku_revenue,
      count(*) over (partition by b.no_pesanan, b.sku) as sku_lines
    from base b
    left join sku_fees sf on sf.no_pesanan = b.no_pesanan and sf.sku = b.sku
  ),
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
  order_lines_all as (
    select
      a.no_pesanan,
      a.line_revenue,
      a.sub_total,
      a.status,
      c.unit_cost,
      case when c.unit_cost is null then 0 else round(c.unit_cost * a.hpp_mult) * a.line_qty end as hpp_amt
    from all_lines a
    left join costs c on c.sku = a.sku and c.cost_month = a.cost_month
  ),
  order_profit as (
    select
      a.no_pesanan,
      coalesce(sum(a.sub_total), 0) as gross,
      coalesce(sum(a.line_revenue), 0) as net,
      coalesce(sum(a.hpp_amt), 0) as hpp,
      coalesce(max(r.fee), 0) as order_fee,
      coalesce(sum(a.line_revenue), 0) - coalesce(sum(a.hpp_amt), 0) - coalesce(max(r.fee), 0) as profit,
      coalesce(bool_or(r.has_fee), false) as has_fee,
      max(pay.amount) as pay_amount,
      bool_or(a.unit_cost is null or a.unit_cost = 0) as hpp_gap,
      bool_or(upper(btrim(coalesce(a.status, ''))) like 'CANCEL%') as cancelled
    from order_lines_all a
    left join raw_fee r on r.no_pesanan = a.no_pesanan
    left join raw_pay pay on pay.no_pesanan = a.no_pesanan
    group by a.no_pesanan
  ),
  order_status as (
    select
      op.*,
      case
        when op.pay_amount is not null and abs(op.pay_amount - op.net) > 1 then 'paid_selisih'
        when op.has_fee or op.pay_amount is not null then 'paid'
        when not op.cancelled and op.net <> 0 then 'unpaid'
        else null
      end as payment_status
    from order_profit op
  ),
  scoped as (
    select
      no_pesanan,
      coalesce(sum(sub_total), 0) as gross,
      coalesce(sum(line_revenue), 0) as net,
      coalesce(sum(hpp_amt), 0) as hpp,
      coalesce(sum(line_fee), 0) as fee,
      bool_or(unit_cost is null or unit_cost = 0) as hpp_gap,
      coalesce(sum(line_revenue - hpp_amt - line_fee), 0) as profit
    from priced
    group by no_pesanan
  ),
  order_head as (
    select no_pesanan, coalesce(max(store_name), '') as store, coalesce(max(channel), '') as channel
    from base_raw
    group by no_pesanan
  ),
  population as (
    select
      os.no_pesanan,
      h.store,
      h.channel,
      os.cancelled,
      case when b.scoped_filter then coalesce(sc.gross, 0) else os.gross end as gross,
      case when b.scoped_filter then coalesce(sc.net, 0) else os.net end as net,
      case when b.scoped_filter then coalesce(sc.hpp, 0) else os.hpp end as hpp,
      case when b.scoped_filter then coalesce(sc.fee, 0) else os.order_fee end as fee,
      case when b.scoped_filter then coalesce(sc.hpp_gap, false) else coalesce(os.hpp_gap, false) end as hpp_missing,
      case when b.scoped_filter then coalesce(sc.profit, 0) else os.profit end as profit
    from order_status os
    join order_head h on h.no_pesanan = os.no_pesanan
    left join scoped sc on sc.no_pesanan = os.no_pesanan
    cross join bounds b
    where b.payment = '' or os.payment_status = b.payment
  ),
  loss as (
    select * from population
    where profit < 0 and not cancelled
  ),
  sku_order as (
    select
      pr.no_pesanan,
      pr.sku,
      max(pr.product_name) as name,
      max(pop.channel) as channel,
      bool_or(pop.cancelled) as cancelled,
      bool_or(l.no_pesanan is not null) as is_loss,
      coalesce(sum(pr.hpp_amt) filter (where pr.unit_cost is not null and pr.unit_cost <> 0), 0) as hpp_known,
      coalesce(sum(pr.line_qty) filter (where pr.unit_cost is not null and pr.unit_cost <> 0), 0) as qty_known,
      bool_or(pr.unit_cost is null or pr.unit_cost = 0) as hpp_missing,
      coalesce(sum(pr.line_revenue - pr.hpp_amt - pr.line_fee), 0) as line_profit
    from priced pr
    join population pop on pop.no_pesanan = pr.no_pesanan
    left join loss l on l.no_pesanan = pr.no_pesanan
    where coalesce(pr.sku, '') <> ''
    group by pr.no_pesanan, pr.sku
  ),
  fee_orders as (
    select * from population
    where not cancelled
       or (select count(*) from population where not cancelled) = 0
  ),
  channel_fee as (
    select channel, coalesce(sum(net), 0) as net, coalesce(sum(fee), 0) as fee
    from fee_orders
    group by channel
  ),
  sku_cost as (
    select
      sku,
      max(name) as name,
      count(distinct no_pesanan) as all_orders,
      coalesce(sum(hpp_known) filter (where not cancelled), 0) as hpp_live,
      coalesce(sum(qty_known) filter (where not cancelled), 0) as qty_live,
      coalesce(sum(hpp_known), 0) as hpp_all,
      coalesce(sum(qty_known), 0) as qty_all,
      bool_or(hpp_missing) filter (where not cancelled) as missing_live,
      bool_or(hpp_missing) as missing_all
    from sku_order
    group by sku
  ),
  sku_loss as (
    select sku, coalesce(sum(line_profit), 0) as loss, count(*) as loss_orders
    from sku_order
    where is_loss and line_profit < 0
    group by sku
  ),
  sku_worst as (
    select distinct on (sku) sku, channel
    from (
      select sku, channel, sum(line_profit) as loss
      from sku_order
      where is_loss and line_profit < 0
      group by sku, channel
    ) ranked_channel
    order by sku, loss asc, channel
  )
  select jsonb_build_object(
    'allOrders', (select count(*) from population),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'gross', gross,
        'net', net,
        'hpp', hpp,
        'fee', fee,
        'profit', profit,
        'hppMissing', hpp_missing
      ) order by profit asc, no_pesanan)
      from loss
    ), '[]'::jsonb),
    'byStoreChannel', coalesce((
      select jsonb_agg(jsonb_build_object(
        'store', store,
        'channel', channel,
        'lossOrders', loss_orders,
        'allOrders', all_orders,
        'loss', loss
      ) order by loss asc, store, channel)
      from (
        select
          pop.store,
          pop.channel,
          count(l.no_pesanan) as loss_orders,
          count(*) as all_orders,
          coalesce(sum(l.profit), 0) as loss
        from population pop
        left join loss l on l.no_pesanan = pop.no_pesanan
        group by pop.store, pop.channel
        having count(l.no_pesanan) > 0
      ) store_channel
    ), '[]'::jsonb),
    'bySku', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sku', sl.sku,
        'name', sc.name,
        'lossOrders', sl.loss_orders,
        'allOrders', sc.all_orders,
        'loss', sl.loss,
        'unitHpp', case
          when sc.qty_live > 0 then sc.hpp_live / sc.qty_live
          when sc.qty_all > 0 then sc.hpp_all / sc.qty_all
          else null
        end,
        'hppMissing', coalesce(sc.missing_live, sc.missing_all, false),
        'channel', sw.channel,
        'feeRatio', case when cf.net > 0 then cf.fee / cf.net else null end
      ) order by sl.loss asc, sl.sku)
      from sku_loss sl
      join sku_cost sc on sc.sku = sl.sku
      join sku_worst sw on sw.sku = sl.sku
      left join channel_fee cf on cf.channel = sw.channel
    ), '[]'::jsonb)
  );
$function$;

grant execute on function public.loss_analysis(jsonb) to authenticated, service_role;
