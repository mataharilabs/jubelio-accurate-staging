-- Master Produk: paged list, product detail, and a reusable per-channel / per-toko fee rate.
-- Profit Produk = line revenue − HPP (round(DPP × 1.11) × qty, missing DPP = 0) − allocated platform fee.
-- Marketing is not subtracted. PPh and GMV Max stay out because sku_fee_shares(profit_only) already drops them.
-- Returns stay in. Cancelled orders stay out. Fees come from order_fees allocated onto lines.
--
-- Additive only. Creates product_fee_rates, products_page, and product_detail.
-- Does not replace orders_page, dashboard_report, or sku_fee_shares.
-- Does not touch batches or sales_lines. Do not apply from the app and do not call /api/seed.
--
--   select proname from pg_proc
--   where proname in ('product_fee_rates', 'products_page', 'product_detail');

-- Average platform fee and the sales totals a margin estimate needs.
-- grain: channel | store (channel + toko) | total.
-- fee_* columns count orders that have an imported (non-deleted) order_fees row.
-- sales_* columns count every non-cancelled line in the window; missing imports contribute fee 0.
create or replace function public.product_fee_rates(p_sku text, p_from date, p_to date)
returns table (
  grain text,
  channel text,
  store_name text,
  fee_revenue numeric,
  fee_qty numeric,
  fee numeric,
  fee_orders integer,
  sales_revenue numeric,
  sales_qty numeric,
  sales_gross numeric,
  sales_hpp numeric,
  sales_fee numeric,
  sales_orders integer,
  hpp_missing boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  with clock as (
    select (now() at time zone 'Asia/Jakarta')::date as today
  ),
  defaults as (
    select
      date_trunc('month', today - interval '1 month')::date as dfrom,
      (date_trunc('month', today)::date - 1) as dto
    from clock
  ),
  span as (
    select
      least(
        coalesce(p_from, p_to, (select dfrom from defaults)),
        coalesce(p_to, p_from, (select dto from defaults))
      ) as dfrom,
      greatest(
        coalesce(p_from, p_to, (select dfrom from defaults)),
        coalesce(p_to, p_from, (select dto from defaults))
      ) as dto
  ),
  sku as (
    select btrim(coalesce(p_sku, '')) as sku
  ),
  lines as (
    select
      s.no_pesanan,
      coalesce(s.channel, '') as channel,
      coalesce(s.store_name, '') as store_name,
      coalesce(s.line_revenue, 0) as revenue,
      coalesce(s.sub_total, 0) as gross,
      coalesce(s.line_qty, 0) as qty,
      case when cost.unit_cost is null then 0 else round(cost.unit_cost * 1.11) * s.line_qty end as hpp,
      (cost.unit_cost is null) as hpp_miss
    from public.v_sales_current s
    join sku on sku.sku <> '' and s.sku = sku.sku
    join span on s.order_day between span.dfrom and span.dto
    left join lateral public.effective_product_cost(s.sku, s.order_day) cost on true
    where upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
  ),
  orders as (
    select
      no_pesanan,
      coalesce(max(channel), '') as channel,
      coalesce(max(store_name), '') as store_name,
      sum(revenue) as revenue,
      sum(gross) as gross,
      sum(qty) as qty,
      sum(hpp) as hpp,
      bool_or(hpp_miss) as hpp_miss
    from lines
    group by no_pesanan
  ),
  fee_rows as (
    select f.no_pesanan, f.fee
    from public.sku_fee_shares(
      (select coalesce(array_agg(distinct no_pesanan), '{}'::text[]) from orders),
      true
    ) f
    join sku on f.sku = sku.sku
  ),
  imported as (
    select distinct f.no_pesanan
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from orders)
  ),
  joined as (
    select
      o.no_pesanan,
      o.channel,
      o.store_name,
      o.revenue,
      o.gross,
      o.qty,
      o.hpp,
      coalesce(o.hpp_miss, false) as hpp_miss,
      coalesce(fr.fee, 0) as fee,
      (imp.no_pesanan is not null) as has_import
    from orders o
    left join fee_rows fr on fr.no_pesanan = o.no_pesanan
    left join imported imp on imp.no_pesanan = o.no_pesanan
  ),
  grouped as (
    select
      'channel'::text as grain,
      channel,
      ''::text as store_name,
      coalesce(sum(revenue) filter (where has_import), 0) as fee_revenue,
      coalesce(sum(qty) filter (where has_import), 0) as fee_qty,
      coalesce(sum(fee) filter (where has_import), 0) as fee,
      cast(count(*) filter (where has_import) as integer) as fee_orders,
      coalesce(sum(revenue), 0) as sales_revenue,
      coalesce(sum(qty), 0) as sales_qty,
      coalesce(sum(gross), 0) as sales_gross,
      coalesce(sum(hpp), 0) as sales_hpp,
      coalesce(sum(fee), 0) as sales_fee,
      cast(count(*) as integer) as sales_orders,
      coalesce(bool_or(hpp_miss), false) as hpp_missing
    from joined
    group by channel
    union all
    select
      'store'::text,
      channel,
      store_name,
      coalesce(sum(revenue) filter (where has_import), 0),
      coalesce(sum(qty) filter (where has_import), 0),
      coalesce(sum(fee) filter (where has_import), 0),
      cast(count(*) filter (where has_import) as integer),
      coalesce(sum(revenue), 0),
      coalesce(sum(qty), 0),
      coalesce(sum(gross), 0),
      coalesce(sum(hpp), 0),
      coalesce(sum(fee), 0),
      cast(count(*) as integer),
      coalesce(bool_or(hpp_miss), false)
    from joined
    group by channel, store_name
    union all
    select
      'total'::text,
      ''::text,
      ''::text,
      coalesce(sum(revenue) filter (where has_import), 0),
      coalesce(sum(qty) filter (where has_import), 0),
      coalesce(sum(fee) filter (where has_import), 0),
      cast(count(*) filter (where has_import) as integer),
      coalesce(sum(revenue), 0),
      coalesce(sum(qty), 0),
      coalesce(sum(gross), 0),
      coalesce(sum(hpp), 0),
      coalesce(sum(fee), 0),
      cast(count(*) as integer),
      coalesce(bool_or(hpp_miss), false)
    from joined
  )
  select *
  from grouped
  where sales_orders > 0;
$$;

comment on function public.product_fee_rates(text, date, date) is
  'Per channel and per toko platform-fee rates for one SKU, from order_fees allocated by sku_fee_shares. Shared with product_detail and the profit calculator.';

create or replace function public.products_page(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with bounds as (
    select
      lower(btrim(coalesce(p->>'q', ''))) as q,
      btrim(coalesce(p->>'brand', '')) as brand,
      btrim(coalesce(p->>'category', '')) as category,
      case when coalesce(p->>'dataStatus', '') in ('deleted', 'all') then p->>'dataStatus' else 'active' end as data_status,
      case when coalesce(p->>'ordered', '') in ('yes', 'no') then p->>'ordered' else '' end as ordered,
      case when coalesce(p->>'gap', '') in ('noHpp', 'notInAccurate', 'incomplete') then p->>'gap' else '' end as gap,
      case
        when coalesce(p->>'month', '') ~ '^\d{4}-\d{2}-\d{2}' then date_trunc('month', substring(p->>'month' from 1 for 10)::date)::date
        when coalesce(p->>'month', '') ~ '^\d{4}-\d{2}$' then (p->>'month' || '-01')::date
        else date_trunc('month', (now() at time zone 'Asia/Jakarta')::date)::date
      end as month,
      case when coalesce(p->>'page', '') ~ '^[0-9]+$' then (p->>'page')::integer else 0 end as page_no,
      case
        when coalesce(nullif(p->>'pageSize', ''), nullif(p->>'limit', ''), '') ~ '^[0-9]+$'
          then least(greatest(coalesce(nullif(p->>'pageSize', ''), nullif(p->>'limit', ''))::integer, 1), 200)
        else 25
      end as size,
      case
        when ltrim(coalesce(p->>'sort', ''), '-') in (
          'sku', 'name', 'category', 'brand', 'hpp', 'hppDate', 'accurate', 'active', 'ordered', 'firstSold', 'updatedAt'
        ) then ltrim(coalesce(p->>'sort', ''), '-')
        else 'sku'
      end as sort_field,
      case
        when coalesce(p->>'sort', '') = '' then false
        when ltrim(coalesce(p->>'sort', ''), '-') in (
          'sku', 'name', 'category', 'brand', 'hpp', 'hppDate', 'accurate', 'active', 'ordered', 'firstSold', 'updatedAt'
        ) then left(coalesce(p->>'sort', ''), 1) = '-'
        else false
      end as sort_desc
  ),
  ordered as materialized (
    select distinct o.sku from public.ordered_skus() o
  ),
  filtered as (
    select
      pr.sku,
      pr.name,
      pr.category_id,
      cat.name as category_name,
      pr.brand_id,
      br.name as brand_name,
      pr.active,
      pr.accurate_found,
      pr.first_sold_at,
      pr.updated_at,
      pr.updated_by,
      cost.unit_cost,
      cost.source as cost_source,
      cost.period_month as cost_month,
      coalesce(cost.carried, false) as cost_carried,
      stamp.fetched_at as cost_fetched,
      (ord.sku is not null) as ordered_flag,
      case when b.sort_field in ('hpp', 'hppDate', 'firstSold', 'updatedAt') then 'num' else 'text' end as sort_kind,
      b.sort_desc,
      case b.sort_field
        when 'name' then lower(coalesce(pr.name, ''))
        when 'category' then lower(coalesce(cat.name, ''))
        when 'brand' then lower(coalesce(br.name, ''))
        when 'accurate' then pr.accurate_found
        when 'active' then case when pr.active then '0' else '1' end
        when 'ordered' then case when ord.sku is not null then '0' else '1' end
        else lower(pr.sku)
      end as sort_text,
      case b.sort_field
        when 'hpp' then cost.unit_cost
        when 'hppDate' then extract(epoch from cost.period_month)::numeric
        when 'firstSold' then extract(epoch from pr.first_sold_at)::numeric
        when 'updatedAt' then extract(epoch from pr.updated_at)::numeric
        else null::numeric
      end as sort_num
    from public.products pr
    cross join bounds b
    left join public.categories cat on cat.id = pr.category_id
    left join public.brands br on br.id = pr.brand_id
    left join ordered ord on ord.sku = pr.sku
    left join lateral public.effective_product_cost(pr.sku, b.month) cost on true
    left join lateral (
      select c.fetched_at
      from public.product_costs c
      where cost.unit_cost is not null
        and c.sku = pr.sku
        and c.period_month = cost.period_month
        and c.source = cost.source
      order by c.fetched_at desc
      limit 1
    ) stamp on true
    where (
        b.q = ''
        or lower(pr.sku) like '%' || replace(replace(replace(b.q, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
        or lower(coalesce(pr.name, '')) like '%' || replace(replace(replace(b.q, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
      )
      and (
        b.brand = ''
        or (b.brand = 'none' and pr.brand_id is null)
        or (b.brand <> 'none' and pr.brand_id::text = b.brand)
      )
      and (
        b.category = ''
        or (b.category = 'none' and pr.category_id is null)
        or (b.category <> 'none' and pr.category_id::text = b.category)
      )
      and (
        b.data_status = 'all'
        or (b.data_status = 'deleted' and pr.active = false)
        or (b.data_status = 'active' and pr.active = true)
      )
      and (
        b.ordered = ''
        or (b.ordered = 'yes' and ord.sku is not null)
        or (b.ordered = 'no' and ord.sku is null)
      )
      and (b.gap <> 'noHpp' or cost.unit_cost is null)
      and (b.gap <> 'notInAccurate' or pr.accurate_found = 'false')
      and (
        b.gap <> 'incomplete'
        or btrim(coalesce(pr.name, '')) = ''
        or pr.category_id is null
        or pr.brand_id is null
      )
  ),
  ranked as (
    select
      filtered.*,
      row_number() over (
        order by
          case when sort_kind = 'num' and not sort_desc then sort_num end asc nulls last,
          case when sort_kind = 'num' and sort_desc then sort_num end desc nulls last,
          case when sort_kind = 'text' and not sort_desc then sort_text end asc,
          case when sort_kind = 'text' and sort_desc then sort_text end desc,
          sku asc
      ) as sort_rank
    from filtered
  )
  select jsonb_build_object(
    'contract', '0024',
    'total', (select count(*) from filtered),
    'missingAccurate', (select count(*) from filtered where accurate_found = 'false'),
    'page', (select page_no from bounds),
    'pageSize', (select size from bounds),
    'month', to_char((select month from bounds), 'YYYY-MM-DD'),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sku', sku,
        'name', name,
        'categoryId', to_jsonb(category_id),
        'categoryName', to_jsonb(category_name),
        'brandId', to_jsonb(brand_id),
        'brandName', to_jsonb(brand_name),
        'active', active,
        'accurateFound', accurate_found,
        'hpp', to_jsonb(unit_cost),
        'hppSource', to_jsonb(cost_source),
        'hppDate', to_jsonb(to_char(cost_month, 'YYYY-MM-DD')),
        'hppCarried', cost_carried,
        'hppUpdatedAt', to_jsonb(to_char(cost_fetched at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
        'firstSoldAt', to_jsonb(to_char(first_sold_at, 'YYYY-MM-DD')),
        'ordered', ordered_flag,
        'updatedAt', to_jsonb(to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
        'updatedBy', to_jsonb(updated_by)
      ) order by sort_rank)
      from (
        select * from ranked
        order by sort_rank
        offset (select page_no from bounds) * (select size from bounds)
        limit (select size from bounds)
      ) page_rows
    ), '[]'::jsonb)
  );
$$;

create or replace function public.product_detail(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with clock as (
    select (now() at time zone 'Asia/Jakarta')::date as today
  ),
  defaults as (
    select
      date_trunc('month', today - interval '1 month')::date as dfrom,
      (date_trunc('month', today)::date - 1) as dto
    from clock
  ),
  raw_days as (
    select
      btrim(coalesce(p->>'sku', '')) as sku,
      case
        when coalesce(p->>'from', '') ~ '^\d{4}-\d{2}-\d{2}$' then substring(p->>'from' from 1 for 10)::date
        else null::date
      end as dfrom,
      case
        when coalesce(p->>'to', '') ~ '^\d{4}-\d{2}-\d{2}$' then substring(p->>'to' from 1 for 10)::date
        else null::date
      end as dto
  ),
  input as (
    select
      sku,
      least(
        coalesce(dfrom, dto, (select dfrom from defaults)),
        coalesce(dto, dfrom, (select dto from defaults))
      ) as dfrom,
      greatest(
        coalesce(dfrom, dto, (select dfrom from defaults)),
        coalesce(dto, dfrom, (select dto from defaults))
      ) as dto
    from raw_days
  ),
  product as (
    select
      pr.sku,
      pr.name,
      pr.category_id,
      cat.name as category_name,
      pr.brand_id,
      br.name as brand_name,
      pr.active,
      pr.accurate_found,
      pr.first_sold_at
    from public.products pr
    join input i on i.sku <> '' and pr.sku = i.sku
    left join public.categories cat on cat.id = pr.category_id
    left join public.brands br on br.id = pr.brand_id
  ),
  last_cost as materialized (
    select c.unit_cost, c.source, c.period_month, c.fetched_at
    from public.product_costs c
    join input i on c.sku = i.sku
    order by c.period_month desc, case when c.source = 'manual' then 0 else 1 end, c.fetched_at desc
    limit 1
  ),
  rates as (
    select *
    from public.product_fee_rates(
      (select sku from input),
      (select dfrom from input),
      (select dto from input)
    )
  )
  select case
    when not exists (select 1 from product) then jsonb_build_object('found', false, 'contract', '0024')
    else jsonb_build_object(
      'found', true,
      'contract', '0024',
      'feesAvailable', true,
      'sku', (select sku from product),
      'name', (select name from product),
      'categoryId', (select category_id from product),
      'categoryName', to_jsonb((select category_name from product)),
      'brandId', (select brand_id from product),
      'brandName', to_jsonb((select brand_name from product)),
      'active', (select active from product),
      'accurateFound', (select accurate_found from product),
      'firstSoldAt', to_jsonb(to_char((select first_sold_at from product), 'YYYY-MM-DD')),
      'from', to_char((select dfrom from input), 'YYYY-MM-DD'),
      'to', to_char((select dto from input), 'YYYY-MM-DD'),
      'lastHpp', coalesce((
        select jsonb_build_object(
          'unitCost', unit_cost,
          'source', source,
          'periodMonth', to_char(period_month, 'YYYY-MM-DD'),
          'fetchedAt', to_char(fetched_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        )
        from last_cost
      ), 'null'::jsonb),
      'rates', coalesce((
        select jsonb_agg(jsonb_build_object(
          'grain', grain,
          'channel', channel,
          'storeName', store_name,
          'feeRevenue', fee_revenue,
          'feeQty', fee_qty,
          'fee', fee,
          'feeOrders', fee_orders,
          'salesRevenue', sales_revenue,
          'salesQty', sales_qty,
          'salesGross', sales_gross,
          'salesHpp', sales_hpp,
          'salesFee', sales_fee,
          'salesOrders', sales_orders,
          'hppMissing', hpp_missing
        ) order by grain, channel, store_name)
        from rates
      ), '[]'::jsonb)
    )
  end;
$$;

revoke all on function public.product_fee_rates(text, date, date) from public, anon;
revoke all on function public.products_page(jsonb) from public, anon;
revoke all on function public.product_detail(jsonb) from public, anon;
grant execute on function public.product_fee_rates(text, date, date) to authenticated, service_role;
grant execute on function public.products_page(jsonb) to authenticated, service_role;
grant execute on function public.product_detail(jsonb) to authenticated, service_role;
