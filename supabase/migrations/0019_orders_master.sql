-- Master Data Pesanan: line grain, payment status, geo/brand filters, and server-side sort.
-- One row per product line. Profit Produk and Biaya Platform Produk are the line.
-- Profit Pesanan and Total Biaya Platform are the whole order, repeated on every line.
-- % Biaya Platform Produk = line fee / line revenue. % Biaya Platform = order fee / order revenue.
-- % Profit = Profit Produk / line revenue. Marketing is not subtracted.
-- Paid (ada selisih) only when sum(order_payments.amount_rp) differs from order revenue by more than Rp 1.
-- Settlement-only orders (order_fees, no payments) are Paid. Tgl Pembayaran is max(paid_at),
-- or the settlement import date when there is no manual payment.
--
-- Additive only. create or replace on orders_page and dashboard_options. Adds order_detail.
-- Does not touch batches, sales_lines, sync_batches, or sync_batch_items.
-- Apply by hand in the Supabase SQL Editor after 0018. Do not call /api/seed.
--
--   select proname from pg_proc where proname in ('orders_page', 'order_detail', 'dashboard_options');

create or replace function public.orders_page(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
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
  bounds as (
    select
      *,
      case
        when raw_key in (
          'noPesanan', 'day', 'channel', 'store', 'sku', 'qty', 'paymentStatus', 'paidAt', 'sync',
          'syncedAt', 'dataStatus', 'status', 'revenue', 'hpp', 'feeProduk', 'orderFee', 'profitProduk', 'profit',
          'pctHpp', 'pctFeeProduk', 'pctFee', 'pctProfit', 'province', 'city'
        ) then raw_key
        else 'day'
      end as sort_key,
      case
        when raw_key in (
          'noPesanan', 'day', 'channel', 'store', 'sku', 'qty', 'paymentStatus', 'paidAt', 'sync',
          'syncedAt', 'dataStatus', 'status', 'revenue', 'hpp', 'feeProduk', 'orderFee', 'profitProduk', 'profit',
          'pctHpp', 'pctFeeProduk', 'pctFee', 'pctProfit', 'province', 'city'
        ) then raw_desc
        else true
      end as sort_desc
    from bounds_raw
  ),
  base as (
    select
      s.line_id, s.version_id, s.no_pesanan, s.tanggal, s.order_day, s.channel, s.store_name,
      s.sku, s.product_name, s.line_qty, s.unit_price, s.sub_total, s.total_nilai_pesanan,
      s.total_diskon, s.unit_diskon, s.revenue_per_unit, s.line_revenue, s.customer_name,
      s.customer_code, s.province, s.city, s.kurir, s.status,
      s.data_status, s.content_updated_at, s.return_case, s.parent_no_pesanan, s.loss_sibling,
      st.synced_at, st.last_sync_status, st.accurate_id,
      c.unit_cost as hpp,
      coalesce(c.carried, false) as hpp_carried,
      (c.unit_cost is null) as hpp_missing,
      case when c.unit_cost is null then 0 else round(c.unit_cost * 1.11) * s.line_qty end as hpp_amt,
      ov.source as order_source
    from public.v_order_lines_master s
    left join public.order_versions ov on ov.id = s.version_id
    left join public.sync_states st on st.no_pesanan = s.no_pesanan
    left join public.products pr on pr.sku = s.sku
    left join public.brands br on br.id = pr.brand_id
    left join lateral public.effective_product_cost(s.sku, s.order_day) c on true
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
  ids as (
    select coalesce(array_agg(distinct no_pesanan), '{}'::text[]) as ids from base
  ),
  sku_fees as (
    select * from public.sku_fee_shares((select ids from ids), true)
  ),
  raw_fee as (
    select f.no_pesanan,
      coalesce(sum(f.amount_rp) filter (
        where f.reduces_profit
          and regexp_replace(lower(btrim(coalesce(f.fee_name_original, ''))), '\s+', ' ', 'g') not in ('biaya iklan gmv max', 'voucher gmv max')
      ), 0) as fee,
      count(*) > 0 as has_fee,
      max(i.created_at) as imported_at
    from public.order_fees f
    left join public.fee_imports i on i.id = f.import_id
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from base)
    group by f.no_pesanan
  ),
  raw_pay as (
    select no_pesanan,
      sum(amount_rp) as amount,
      max(paid_at) as paid_at
    from public.order_payments
    where deleted_at is null
      and no_pesanan in (select no_pesanan from base)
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
      s.no_pesanan,
      s.line_revenue,
      s.status,
      case when c.unit_cost is null then 0 else round(c.unit_cost * 1.11) * s.line_qty end as hpp_amt
    from public.v_order_lines_master s
    left join lateral public.effective_product_cost(s.sku, s.order_day) c on true
    cross join bounds b
    where s.no_pesanan in (select no_pesanan from base)
      and (b.data_status = 'all' or s.data_status = b.data_status)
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
    select f.*, row_number() over (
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
    ) as sort_rank
    from filtered f
    cross join bounds b
  ),
  counted as (
    select count(*) as total, count(distinct no_pesanan) as orders from filtered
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
        select * from ranked
        order by sort_rank
        offset (select page_no from bounds) * (select size from bounds)
        limit (select size from bounds)
      ) page_rows
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.orders_page(jsonb) from public, anon;
grant execute on function public.orders_page(jsonb) to authenticated, service_role;

create or replace function public.order_detail(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with target as (
    select btrim(coalesce(p->>'noPesanan', p->>'no', '')) as no_pesanan
  ),
  lines as (
    select
      s.line_id, s.version_id, s.no_pesanan, s.tanggal, s.order_day, s.channel, s.store_name,
      s.sku, s.product_name, s.line_qty, s.unit_price, s.line_revenue, s.customer_name,
      s.customer_code, s.province, s.city, s.kurir, s.status, s.data_status, s.content_updated_at,
      s.return_case, s.loss_sibling, s.parent_no_pesanan,
      case when c.unit_cost is null then 0 else round(c.unit_cost * 1.11) * s.line_qty end as hpp_amt,
      (c.unit_cost is null) as hpp_missing
    from public.v_order_lines_master s
    left join lateral public.effective_product_cost(s.sku, s.order_day) c on true
    join target t on t.no_pesanan = s.no_pesanan
    where t.no_pesanan <> ''
  ),
  sku_fees as (
    select * from public.sku_fee_shares((select coalesce(array_agg(distinct no_pesanan), '{}'::text[]) from lines), true)
  ),
  lined as (
    select
      l.*,
      coalesce(sf.fee, 0) as sku_fee,
      sum(l.line_revenue) over (partition by l.sku) as sku_revenue,
      count(*) over (partition by l.sku) as sku_lines
    from lines l
    left join sku_fees sf on sf.no_pesanan = l.no_pesanan and sf.sku = l.sku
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
  raw_fee as (
    select
      coalesce(sum(f.amount_rp) filter (
        where f.reduces_profit
          and regexp_replace(lower(btrim(coalesce(f.fee_name_original, ''))), '\s+', ' ', 'g') not in ('biaya iklan gmv max', 'voucher gmv max')
      ), 0) as fee,
      count(*) > 0 as has_fee,
      max(i.created_at) as imported_at
    from public.order_fees f
    left join public.fee_imports i on i.id = f.import_id
    where f.deleted_at is null
      and f.no_pesanan = (select no_pesanan from target)
  ),
  raw_pay as (
    select
      sum(amount_rp) as amount,
      max(paid_at) as paid_at,
      count(*) > 0 as has_payment
    from public.order_payments
    where deleted_at is null
      and no_pesanan = (select no_pesanan from target)
  ),
  header as (
    select
      max(no_pesanan) as no_pesanan,
      max(order_day) as order_day,
      max(tanggal) as tanggal,
      max(channel) as channel,
      max(store_name) as store_name,
      max(status) as status,
      max(customer_name) as customer_name,
      max(customer_code) as customer_code,
      max(province) as province,
      max(city) as city,
      max(kurir) as kurir,
      max(data_status) as data_status,
      max(content_updated_at) as content_updated_at,
      max(return_case) as return_case,
      bool_or(loss_sibling) as loss_sibling,
      coalesce(sum(line_revenue), 0) as revenue,
      coalesce(sum(hpp_amt), 0) as hpp
    from lines
  )
  select case
    when not exists (select 1 from lines) then jsonb_build_object('found', false)
    else jsonb_build_object(
      'found', true,
      'noPesanan', h.no_pesanan,
      'day', to_char(h.order_day, 'YYYY-MM-DD'),
      'tanggal', to_char(h.tanggal at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'),
      'channel', h.channel,
      'storeName', h.store_name,
      'status', h.status,
      'customerName', h.customer_name,
      'customerCode', h.customer_code,
      'province', h.province,
      'city', h.city,
      'kurir', h.kurir,
      'dataStatus', h.data_status,
      'contentUpdatedAt', to_char(h.content_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
      'returnCase', h.return_case,
      'lossSibling', coalesce(h.loss_sibling, false),
      'revenue', h.revenue,
      'hpp', h.hpp,
      'fee', coalesce((select fee from raw_fee), 0),
      'profit', h.revenue - h.hpp - coalesce((select fee from raw_fee), 0),
      'paymentStatus', case
        when (select amount from raw_pay) is not null and abs((select amount from raw_pay) - h.revenue) > 1 then 'paid_selisih'
        when coalesce((select has_fee from raw_fee), false) or coalesce((select has_payment from raw_pay), false) then 'paid'
        when upper(btrim(coalesce(h.status, ''))) not like 'CANCEL%' and h.revenue <> 0 then 'unpaid'
        else null
      end,
      'paidVia', case
        when coalesce((select has_fee from raw_fee), false) then 'settlement'
        when coalesce((select has_payment from raw_pay), false) then 'manual'
        else null
      end,
      'paidAt', to_char(
        case
          when (select paid_at from raw_pay) is not null then (select paid_at from raw_pay)
          else (select imported_at from raw_fee)::date
        end,
        'YYYY-MM-DD'
      ),
      'paidAtSource', case
        when (select paid_at from raw_pay) is not null then 'payment'
        when (select imported_at from raw_fee) is not null then 'settlement'
        else null
      end,
      'syncedAt', to_char(st.synced_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
      'synced', (st.last_sync_status = 'tersinkron' or coalesce(st.accurate_id, '') <> ''),
      'accurateId', st.accurate_id,
      'accurateNumber', st.accurate_number,
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'lineId', line_id,
          'sku', sku,
          'productName', product_name,
          'qty', line_qty,
          'unitPrice', unit_price,
          'revenue', line_revenue,
          'hpp', hpp_amt,
          'hppMissing', hpp_missing,
          'feeShare', line_fee,
          'profitProduk', line_revenue - hpp_amt - line_fee,
          'pctHpp', case when line_revenue = 0 then null else hpp_amt / line_revenue * 100 end,
          'pctFee', case when line_revenue = 0 then null else line_fee / line_revenue * 100 end,
          'pctProfit', case when line_revenue = 0 then null else (line_revenue - hpp_amt - line_fee) / line_revenue * 100 end
        ) order by sku, line_id)
        from priced
      ), '[]'::jsonb),
      'fees', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', f.id,
          'sku', f.sku,
          'feeGroup', f.fee_group,
          'feeName', f.fee_name_original,
          'amount', f.amount_rp,
          'reducesProfit', f.reduces_profit,
          'countsInProfit', f.reduces_profit and regexp_replace(lower(btrim(coalesce(f.fee_name_original, ''))), '\s+', ' ', 'g') not in ('biaya iklan gmv max', 'voucher gmv max')
        ) order by f.fee_group, f.fee_name_original)
        from public.order_fees f
        where f.deleted_at is null
          and f.no_pesanan = h.no_pesanan
      ), '[]'::jsonb),
      'payments', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', id,
          'amount', amount_rp,
          'paidAt', to_char(paid_at, 'YYYY-MM-DD'),
          'method', method,
          'note', note
        ) order by paid_at desc, created_at desc)
        from public.order_payments
        where deleted_at is null
          and no_pesanan = h.no_pesanan
      ), '[]'::jsonb),
      'versions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', id,
          'versionNo', version_no,
          'source', source,
          'createdAt', to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'),
          'status', status
        ) order by version_no desc)
        from public.order_versions
        where no_pesanan = h.no_pesanan
      ), '[]'::jsonb)
    )
  end
  from header h
  left join public.sync_states st on st.no_pesanan = h.no_pesanan;
$$;

revoke all on function public.order_detail(jsonb) from public, anon;
grant execute on function public.order_detail(jsonb) to authenticated, service_role;

create or replace function public.dashboard_options()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'channels', coalesce((select jsonb_agg(x order by x) from (select distinct channel x from public.v_sales_current where channel <> '') s), '[]'::jsonb),
    'stores', coalesce((select jsonb_agg(x order by x) from (select distinct store_name x from public.v_sales_current where store_name <> '') s), '[]'::jsonb),
    'provinces', coalesce((select jsonb_agg(x order by x) from (select distinct province x from public.v_sales_current where province <> '') s), '[]'::jsonb),
    'cities', coalesce((select jsonb_agg(x order by x) from (select distinct city x from public.v_sales_current where city <> '') s), '[]'::jsonb),
    'statuses', coalesce((select jsonb_agg(x order by x) from (select distinct status x from public.v_sales_current where status <> '') s), '[]'::jsonb),
    'couriers', coalesce((select jsonb_agg(x order by x) from (select distinct kurir x from public.v_sales_current where kurir <> '') s), '[]'::jsonb),
    'skus', coalesce((select jsonb_agg(x order by x) from (select distinct sku x from public.v_sales_current where sku <> '') s), '[]'::jsonb),
    'brands', coalesce((select jsonb_agg(x order by x) from (
      select distinct coalesce(br.name, '') x
      from public.v_sales_current s
      left join public.products pr on pr.sku = s.sku
      left join public.brands br on br.id = pr.brand_id
      where coalesce(br.name, '') <> ''
    ) s), '[]'::jsonb),
    'places', coalesce((select jsonb_agg(jsonb_build_object('province', province, 'city', city) order by province, city) from (
      select distinct province, city
      from public.v_sales_current
      where coalesce(province, '') <> '' or coalesce(city, '') <> ''
    ) s), '[]'::jsonb),
    'minDay', (select to_char(min(order_day), 'YYYY-MM-DD') from public.v_sales_current),
    'maxDay', (select to_char(max(order_day), 'YYYY-MM-DD') from public.v_sales_current)
  );
$$;

revoke all on function public.dashboard_options() from public, anon;
grant execute on function public.dashboard_options() to authenticated, service_role;
