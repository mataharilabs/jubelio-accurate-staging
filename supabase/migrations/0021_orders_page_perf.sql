-- Master Data Pesanan: make orders_page fast enough for the 8s API statement timeout.
-- Same JSON contract ('0019') and the same rows/totals as 0019 + 0020; only the plan changes.
--
-- Why: the default /pesanan view has no date filter, so orders_page ran over every line
-- (27k lines / 18.8k orders) and took ~5s on its own. Together with the all-time
-- dashboard_report the page also fired, it went past authenticator's statement_timeout=8s
-- ("canceling statement due to statement timeout").
--
-- What changed:
--   1. effective_product_cost was called once per line, twice (base + order_lines_all).
--      It only depends on (sku, month), so it is now looked up once per (sku, month).
--   2. Fast path: when there is no payment/special filter and the sort key is not a fee,
--      payment or profit column, total/orders/ranking come from the filtered lines alone and
--      fees, payments, sku fee shares and order profit are computed only for the orders on
--      the requested page. Every per-line value is per-order, so the page rows are identical.
--   3. The GMV Max fee-name regexp only runs on fee names that contain 'gmv'.
--   4. work_mem 32MB for this function so the wide sorts stay in memory.
--
-- Additive only: create or replace on orders_page. No tables, indexes or data touched.
-- Does not touch batches, sales_lines, sync_batches, or sync_batch_items. Do not call /api/seed.
-- Verify after applying:
--   select (public.orders_page('{}'::jsonb))->>'contract';  -- '0019'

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
      (payment = '' and special = '' and sort_key not in ('paymentStatus', 'paidAt', 'feeProduk', 'orderFee', 'profitProduk', 'profit', 'pctFeeProduk', 'pctFee', 'pctProfit')) as fast
    from bounds_sorted
  ),
  base_raw as (
    select
      s.line_id, s.version_id, s.no_pesanan, s.tanggal, s.order_day, s.channel, s.store_name,
      s.sku, s.product_name, s.line_qty, s.unit_price, s.sub_total, s.total_nilai_pesanan,
      s.total_diskon, s.unit_diskon, s.revenue_per_unit, s.line_revenue, s.customer_name,
      s.customer_code, s.province, s.city, s.kurir, s.status,
      s.data_status, s.content_updated_at, s.return_case, s.parent_no_pesanan, s.loss_sibling,
      st.synced_at, st.last_sync_status, st.accurate_id,
      ov.source as order_source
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
      case when c.unit_cost is null then 0 else round(c.unit_cost * 1.11) * r.line_qty end as hpp_amt,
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
    select s.no_pesanan, s.sku, s.line_qty, s.line_revenue, s.status, date_trunc('month', s.order_day)::date as cost_month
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
      case when c.unit_cost is null then 0 else round(c.unit_cost * 1.11) * r.line_qty end as hpp_amt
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
      a.status,
      case when c.unit_cost is null then 0 else round(c.unit_cost * 1.11) * a.line_qty end as hpp_amt
    from all_lines a
    left join costs c on c.sku = a.sku and c.cost_month = a.cost_month
  ),
  order_profit as (
    select
      a.no_pesanan,
      sum(a.line_revenue) as net,
      sum(a.hpp_amt) as hpp,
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
  filtered as (
    select
      pr.*,
      os.profit as order_profit,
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
    cross join bounds b
    where (b.payment = '' or os.payment_status = b.payment)
      and (
        b.special = ''
        or (b.special = 'profit' and os.profit > 0)
        or (b.special = 'loss' and os.profit < 0 and not os.cancelled)
        or (b.special = 'zero' and os.profit = 0)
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
        'orderProfit', order_profit,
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
