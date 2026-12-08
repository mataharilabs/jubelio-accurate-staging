-- Settlement list and the two gap counts.
-- Additive: create or replace functions only. No tables, columns, indexes, or data changes.
-- Does not touch batches, sales_lines, order_versions, or order_lines.
-- Apply by hand in the SQL Editor after 0030. Does not replace orders_page or dashboard_report.
-- Do not run this from the app, do not call /api/seed, and do not apply it from CI.
--
-- Exclude PPN (p.excludePpn) divides line revenue by 1.11 before the payment
-- comparison and before the card totals, the same way orders_page does.
-- Row JSON uses to_jsonb, not a wide jsonb_build_object, so it stays under
-- Postgres' 100-argument limit.
--
-- The payment status CASE below is the same one orders_page has used since 0019:
--   when pay_amount is not null and abs(pay_amount - net) > 1 then 'paid_selisih'
--   when has_fee or pay_amount is not null then 'paid'
--   when not cancelled and net <> 0 then 'unpaid'
-- pay_amount is the sum of active order_payments.amount_rp (manual or template).
-- has_fee is any active order_fees row, including a zero-fee settlement marker.
-- net is the sum of line revenue on every active line of the order.
-- cancelled is true when any of those lines has a status like CANCEL%.
-- A gap of Rp 1 or less stays Lunas. There is no stored marketplace net payout,
-- so a fee import alone never becomes paid_selisih.
--
-- Belum ada settlement counts distinct orders that orders_page returns for
-- payment=unpaid, excludeReturns, excludeCancelled, dataStatus=active, and the
-- same date / toko / channel / q / status / sku / brand / province / city filters.
-- The order must have at least one line that survives the return and cancel
-- filters. Revenue is the order net above, summed once per order.
--
-- Total diterima ≠ Revenue counts distinct orders that orders_page returns for
-- payment=paid_selisih with those dimensional filters and WITHOUT dropping
-- returns or cancels. The difference is sum(pay_amount - net).
--
-- Confirm:
--   select (public.settlement_summary('{}'::jsonb))->'unpaid'->>'orders';

create or replace function public.settlement_summary(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
set work_mem = '32MB'
as $function$
  with bounds as (
    select
      coalesce(nullif(p->>'from', '')::date, date '0001-01-01') as dfrom,
      coalesce(nullif(p->>'to', '')::date, date '9999-12-31') as dto,
      lower(btrim(coalesce(p->>'q', ''))) as q,
      coalesce(nullif(p->>'dataStatus', ''), 'active') as data_status,
      coalesce(p->>'excludeReturns', '') in ('1', 'true', 't') as exclude_returns,
      case
        when p ? 'excludeCancelled' then coalesce(p->>'excludeCancelled', '') in ('1', 'true', 't')
        else true
      end as exclude_cancelled,
      coalesce(p->>'excludePpn', '') in ('1', 'true', 't') as exclude_ppn
  ),
  lines as (
    select
      s.no_pesanan,
      s.line_revenue,
      s.status,
      coalesce(s.channel, '') as channel,
      coalesce(s.store_name, '') as store_name
    from public.v_order_lines_master s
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
        b.q = ''
        or strpos(lower(concat_ws(' ', s.no_pesanan, s.sku, s.product_name, s.customer_name, s.store_name, s.city, s.channel)), b.q) > 0
      )
  ),
  scoped as (
    select distinct no_pesanan from lines
  ),
  qualifying as (
    select distinct l.no_pesanan
    from lines l
    cross join bounds b
    where (
        not b.exclude_returns
        or upper(btrim(coalesce(l.status, ''))) <> 'RETURNED'
      )
      and (
        not b.exclude_cancelled
        or not (upper(btrim(coalesce(l.status, ''))) like 'CANCEL%')
      )
  ),
  all_lines as (
    select
      s.no_pesanan,
      s.line_revenue,
      s.status,
      coalesce(s.channel, '') as channel,
      coalesce(s.store_name, '') as store_name
    from public.v_order_lines_master s
    cross join bounds b
    where s.no_pesanan in (select no_pesanan from scoped)
      and (b.data_status = 'all' or s.data_status = b.data_status)
  ),
  orders as (
    select
      a.no_pesanan,
      coalesce(sum(a.line_revenue), 0) / (select case when exclude_ppn then 1.11 else 1 end from bounds) as net,
      bool_or(upper(btrim(coalesce(a.status, ''))) like 'CANCEL%') as cancelled,
      max(a.channel) as channel,
      max(a.store_name) as store_name,
      (q.no_pesanan is not null) as in_unpaid_scope
    from all_lines a
    left join qualifying q on q.no_pesanan = a.no_pesanan
    group by a.no_pesanan, q.no_pesanan
  ),
  fees as (
    select f.no_pesanan
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from scoped)
    group by f.no_pesanan
  ),
  pays as (
    select no_pesanan, sum(amount_rp) as pay_amount
    from public.order_payments
    where deleted_at is null
      and no_pesanan in (select no_pesanan from scoped)
    group by no_pesanan
  ),
  facts as (
    select
      o.*,
      (f.no_pesanan is not null) as has_fee,
      p.pay_amount,
      case
        when p.pay_amount is not null and abs(p.pay_amount - o.net) > 1 then 'paid_selisih'
        when (f.no_pesanan is not null) or p.pay_amount is not null then 'paid'
        when not o.cancelled and o.net <> 0 then 'unpaid'
        else null
      end as payment_status
    from orders o
    left join fees f on f.no_pesanan = o.no_pesanan
    left join pays p on p.no_pesanan = o.no_pesanan
  ),
  unpaid as (
    select * from facts
    where in_unpaid_scope and payment_status = 'unpaid'
  ),
  selisih as (
    select * from facts
    where payment_status = 'paid_selisih'
  ),
  groups as (
    select channel, store_name, count(*) as orders, coalesce(sum(net), 0) as revenue
    from unpaid
    group by channel, store_name
  )
  select jsonb_build_object(
    'unpaid', jsonb_build_object(
      'orders', coalesce((select count(*) from unpaid), 0),
      'revenue', coalesce((select sum(net) from unpaid), 0),
      'groups', coalesce((
        select jsonb_agg(jsonb_build_object(
          'channel', channel,
          'storeName', store_name,
          'orders', orders,
          'revenue', revenue
        ) order by revenue desc, orders desc, store_name, channel)
        from groups
      ), '[]'::jsonb)
    ),
    'selisih', jsonb_build_object(
      'orders', coalesce((select count(*) from selisih), 0),
      'difference', coalesce((select sum(pay_amount - net) from selisih), 0)
    )
  );
$function$;

revoke all on function public.settlement_summary(jsonb) from public, anon;
grant execute on function public.settlement_summary(jsonb) to authenticated, service_role;

create or replace function public.settlements_page(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
set work_mem = '32MB'
as $function$
  with bounds as (
    select
      coalesce(nullif(p->>'from', '')::date, date '0001-01-01') as dfrom,
      coalesce(nullif(p->>'to', '')::date, date '9999-12-31') as dto,
      lower(btrim(coalesce(p->>'q', ''))) as q,
      coalesce(nullif(p->>'dataStatus', ''), 'active') as data_status,
      case when coalesce(p->>'source', '') in ('marketplace', 'manual') then p->>'source' else '' end as source,
      case when coalesce(p->>'status', '') in ('paid', 'paid_selisih') then p->>'status' else '' end as status,
      coalesce(p->>'excludePpn', '') in ('1', 'true', 't') as exclude_ppn,
      greatest(coalesce((p->>'page')::integer, 0), 0) as page_no,
      least(greatest(coalesce((p->>'pageSize')::integer, 25), 1), 2000) as size
  ),
  candidates as (
    select no_pesanan from public.order_fees where deleted_at is null
    union
    select no_pesanan from public.order_payments where deleted_at is null
  ),
  lines as (
    select s.no_pesanan
    from public.v_order_lines_master s
    join candidates c on c.no_pesanan = s.no_pesanan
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
        b.q = ''
        or strpos(lower(concat_ws(' ', s.no_pesanan, s.sku, s.product_name, s.customer_name, s.store_name, s.city, s.channel)), b.q) > 0
      )
  ),
  scoped as (
    select distinct no_pesanan from lines
  ),
  all_lines as (
    select
      s.no_pesanan,
      s.order_day,
      s.line_revenue,
      s.status,
      coalesce(s.channel, '') as channel,
      coalesce(s.store_name, '') as store_name
    from public.v_order_lines_master s
    cross join bounds b
    where s.no_pesanan in (select no_pesanan from scoped)
      and (b.data_status = 'all' or s.data_status = b.data_status)
  ),
  orders as (
    select
      a.no_pesanan,
      min(a.order_day) as order_day,
      coalesce(sum(a.line_revenue), 0) / (select case when exclude_ppn then 1.11 else 1 end from bounds) as net,
      bool_or(upper(btrim(coalesce(a.status, ''))) like 'CANCEL%') as cancelled,
      max(a.channel) as channel,
      max(a.store_name) as store_name
    from all_lines a
    group by a.no_pesanan
  ),
  fees as (
    select
      f.no_pesanan,
      max(f.marketplace) as marketplace,
      max(i.created_at) as imported_at
    from public.order_fees f
    left join public.fee_imports i on i.id = f.import_id
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from scoped)
    group by f.no_pesanan
  ),
  pays as (
    select
      no_pesanan,
      sum(amount_rp) as pay_amount,
      sum(amount_rp) filter (where source = 'manual') as manual_amount,
      sum(amount_rp) filter (where source = 'template') as template_amount,
      max(paid_at) filter (where source = 'manual') as manual_paid_at,
      max(paid_at) filter (where source = 'template') as template_paid_at,
      max(method) filter (where source = 'manual') as method,
      max(note) filter (where source = 'manual') as note,
      coalesce(jsonb_agg(id::text) filter (where source = 'manual'), '[]'::jsonb) as payment_ids
    from public.order_payments
    where deleted_at is null
      and no_pesanan in (select no_pesanan from scoped)
    group by no_pesanan
  ),
  facts as (
    select
      o.*,
      (f.no_pesanan is not null) as has_fee,
      coalesce(f.marketplace, '') as marketplace,
      f.imported_at,
      p.pay_amount,
      p.manual_amount,
      p.template_amount,
      p.manual_paid_at,
      p.template_paid_at,
      coalesce(p.method, '') as method,
      coalesce(p.note, '') as note,
      coalesce(p.payment_ids, '[]'::jsonb) as payment_ids,
      case
        when p.pay_amount is not null and abs(p.pay_amount - o.net) > 1 then 'paid_selisih'
        when (f.no_pesanan is not null) or p.pay_amount is not null then 'paid'
        when not o.cancelled and o.net <> 0 then 'unpaid'
        else null
      end as payment_status
    from orders o
    left join fees f on f.no_pesanan = o.no_pesanan
    left join pays p on p.no_pesanan = o.no_pesanan
  ),
  expanded as (
    select
      f.no_pesanan || ':marketplace' as key,
      f.no_pesanan,
      f.order_day,
      coalesce((f.imported_at at time zone 'UTC')::date, f.template_paid_at) as settled_on,
      f.channel,
      f.store_name,
      'marketplace'::text as source,
      f.marketplace,
      f.net,
      f.template_amount as received,
      case when f.template_amount is null then null else f.template_amount - f.net end as diff,
      f.payment_status,
      ''::text as method,
      ''::text as note,
      '[]'::jsonb as payment_ids
    from facts f
    where f.has_fee or f.template_amount is not null
    union all
    select
      f.no_pesanan || ':manual',
      f.no_pesanan,
      f.order_day,
      f.manual_paid_at,
      f.channel,
      f.store_name,
      'manual',
      '',
      f.net,
      f.manual_amount,
      f.manual_amount - f.net,
      f.payment_status,
      f.method,
      f.note,
      f.payment_ids
    from facts f
    where f.manual_amount is not null
  ),
  filtered as (
    select e.*
    from expanded e
    cross join bounds b
    where (b.source = '' or e.source = b.source)
      and (b.status = '' or e.payment_status = b.status)
  ),
  counted as (
    select count(*) as total from filtered
  )
  select jsonb_build_object(
    'total', coalesce((select total from counted), 0),
    'page', (select page_no from bounds),
    'pages', greatest(1, ceil(coalesce((select total from counted), 0)::numeric / (select size from bounds))),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(t) order by t."orderDay" desc, t."noPesanan", t.source)
      from (
        select
          key,
          no_pesanan as "noPesanan",
          to_char(order_day, 'YYYY-MM-DD') as "orderDay",
          to_char(settled_on, 'YYYY-MM-DD') as "settledAt",
          channel,
          store_name as "storeName",
          source,
          marketplace,
          net as revenue,
          received,
          diff,
          payment_status as "paymentStatus",
          method,
          note,
          payment_ids as "paymentIds"
        from filtered
        order by order_day desc, no_pesanan, source
        offset (select page_no from bounds) * (select size from bounds)
        limit (select size from bounds)
      ) t
    ), '[]'::jsonb)
  );
$function$;

revoke all on function public.settlements_page(jsonb) from public, anon;
grant execute on function public.settlements_page(jsonb) to authenticated, service_role;
