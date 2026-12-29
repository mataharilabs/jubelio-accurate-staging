-- Rewrite settlement read functions; preserve signatures, output, and security-invoker behavior.
-- Apply after 0047, and before deploying application code that calls settlement_options().
-- Apply by hand in the SQL Editor. Do not run this from the app, do not call /api/seed, and do not apply it from CI.
-- Previous definitions: 0031_settlement_unified.sql (settlement_summary, settlements_page)
-- and 0016_order_fees.sql (fee_report).
--
-- settlement_summary reads current order versions and lines once, then aggregates.
-- settlements_page computes line amounts for the visible page, except when a payment
-- status filter needs the amount to decide which rows belong on the page.
-- fee_report builds only the requested report kind.
-- settlement_options() returns channel and store names for the Settlement filters.
-- Date defaults stay unbounded here (0001-01-01 .. 9999-12-31). The Settlement APIs
-- apply the 30-day window; Dashboard Toko still sends its own from/to.

begin;
set local lock_timeout = '3s';

create or replace function public.settlement_summary(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
set work_mem = '32MB'
set plan_cache_mode = force_custom_plan
as $function$
declare
  v_from date := coalesce(nullif(p->>'from', '')::date, date '0001-01-01');
  v_to date := coalesce(nullif(p->>'to', '')::date, date '9999-12-31');
  v_q text := lower(btrim(coalesce(p->>'q', '')));
  v_data text := coalesce(nullif(p->>'dataStatus', ''), 'active');
  v_line_filter boolean;
  v_div numeric := case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1.11 else 1 end;
  v_exclude_returns boolean := coalesce(p->>'excludeReturns', '') in ('1', 'true', 't');
  v_exclude_cancelled boolean := case
    when p ? 'excludeCancelled' then coalesce(p->>'excludeCancelled', '') in ('1', 'true', 't')
    else true
  end;
  result jsonb;
begin
  v_line_filter := v_q <> ''
    or coalesce(jsonb_array_length(p->'brands'), 0) > 0
    or coalesce(jsonb_array_length(p->'skus'), 0) > 0;

  with selected_orders as materialized (
    select
      v.id,
      v.no_pesanan,
      v.order_day,
      v.status,
      coalesce(v.channel, '') as channel,
      coalesce(v.store_name, '') as store_name
    from public.order_versions v
    where v.is_current
      and v.source <> all (array['cancel'::text, 'manual_delete'::text])
      and v.order_day >= v_from and v.order_day <= v_to
      and (v_data = 'all' or coalesce(v.data_status, 'active') = v_data)
      and (coalesce(jsonb_array_length(p->'statuses'), 0) = 0 or v.status in (select jsonb_array_elements_text(p->'statuses')))
      and (coalesce(jsonb_array_length(p->'channels'), 0) = 0 or v.channel in (select jsonb_array_elements_text(p->'channels')))
      and (coalesce(jsonb_array_length(p->'stores'), 0) = 0 or v.store_name in (select jsonb_array_elements_text(p->'stores')))
      and (coalesce(jsonb_array_length(p->'provinces'), 0) = 0 or v.province in (select jsonb_array_elements_text(p->'provinces')))
      and (coalesce(jsonb_array_length(p->'cities'), 0) = 0 or v.city in (select jsonb_array_elements_text(p->'cities')))
      and (
        not v_line_filter
        or exists (
          select 1
          from public.order_lines l
          left join public.products pr on pr.sku = l.sku
          left join public.brands br on br.id = pr.brand_id
          where l.version_id = v.id
            and (v_q = '' or strpos(lower(concat_ws(' ', v.no_pesanan, l.sku, l.product_name, v.customer_name, v.store_name, v.city, v.channel)), v_q) > 0)
            and (coalesce(jsonb_array_length(p->'brands'), 0) = 0 or coalesce(br.name, '') in (select jsonb_array_elements_text(p->'brands')))
            and (coalesce(jsonb_array_length(p->'skus'), 0) = 0 or l.sku in (select jsonb_array_elements_text(p->'skus')))
        )
      )
  ),
  orders as (
    select
      v.no_pesanan,
      v.order_day,
      coalesce(sum(coalesce(l.revenue_per_unit, 0) * l.qty), 0) / v_div as net,
      upper(btrim(coalesce(v.status, ''))) like 'CANCEL%' as cancelled,
      v.status,
      v.channel,
      v.store_name
    from selected_orders v
    join public.order_lines l on l.version_id = v.id
    group by v.id, v.no_pesanan, v.order_day, v.status, v.channel, v.store_name
  ),
  fees as materialized (
    select distinct f.no_pesanan
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from selected_orders)
  ),
  pays as materialized (
    select p.no_pesanan, sum(p.amount_rp) as pay_amount
    from public.order_payments p
    where p.deleted_at is null
      and p.no_pesanan in (select no_pesanan from selected_orders)
    group by p.no_pesanan
  ),
  facts as materialized (
    select
      o.*,
      pay.pay_amount,
      case
        when pay.pay_amount is not null and abs(pay.pay_amount - o.net) > 1 then 'paid_selisih'
        when f.no_pesanan is not null or pay.pay_amount is not null then 'paid'
        when not o.cancelled and o.net <> 0 then 'unpaid'
        else null
      end as payment_status
    from orders o
    left join fees f on f.no_pesanan = o.no_pesanan
    left join pays pay on pay.no_pesanan = o.no_pesanan
  ),
  unpaid as materialized (
    select f.*
    from facts f
    where f.payment_status = 'unpaid'
      and (not v_exclude_returns or upper(btrim(coalesce(f.status, ''))) <> 'RETURNED')
      and (not v_exclude_cancelled or not (upper(btrim(coalesce(f.status, ''))) like 'CANCEL%'))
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
    'selisih', (
      select jsonb_build_object(
        'orders', count(*),
        'difference', coalesce(sum(pay_amount - net), 0)
      )
      from facts
      where payment_status = 'paid_selisih'
    )
  ) into result;

  return result;
end;
$function$;

revoke all on function public.settlement_summary(jsonb) from public, anon;
grant execute on function public.settlement_summary(jsonb) to authenticated, service_role;

create or replace function public.settlements_page(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
set work_mem = '32MB'
set plan_cache_mode = force_custom_plan
as $function$
declare
  v_from date := coalesce(nullif(p->>'from', '')::date, date '0001-01-01');
  v_to date := coalesce(nullif(p->>'to', '')::date, date '9999-12-31');
  v_q text := lower(btrim(coalesce(p->>'q', '')));
  v_data text := coalesce(nullif(p->>'dataStatus', ''), 'active');
  v_line_filter boolean;
  v_div numeric := case when coalesce(p->>'excludePpn', '') in ('1', 'true', 't') then 1.11 else 1 end;
  v_source text := case when coalesce(p->>'source', '') in ('marketplace', 'manual') then p->>'source' else '' end;
  v_status text := case when coalesce(p->>'status', '') in ('paid', 'paid_selisih') then p->>'status' else '' end;
  v_page integer := greatest(coalesce((p->>'page')::integer, 0), 0);
  v_size integer := least(greatest(coalesce((p->>'pageSize')::integer, 25), 1), 2000);
  result jsonb;
begin
  v_line_filter := v_q <> ''
    or coalesce(jsonb_array_length(p->'brands'), 0) > 0
    or coalesce(jsonb_array_length(p->'skus'), 0) > 0;

  with selected_orders as materialized (
    select
      v.id,
      v.no_pesanan,
      v.order_day,
      v.status,
      coalesce(v.channel, '') as channel,
      coalesce(v.store_name, '') as store_name
    from public.order_versions v
    where v.is_current
      and v.source <> all (array['cancel'::text, 'manual_delete'::text])
      and v.order_day >= v_from and v.order_day <= v_to
      and (v_data = 'all' or coalesce(v.data_status, 'active') = v_data)
      and (coalesce(jsonb_array_length(p->'statuses'), 0) = 0 or v.status in (select jsonb_array_elements_text(p->'statuses')))
      and (coalesce(jsonb_array_length(p->'channels'), 0) = 0 or v.channel in (select jsonb_array_elements_text(p->'channels')))
      and (coalesce(jsonb_array_length(p->'stores'), 0) = 0 or v.store_name in (select jsonb_array_elements_text(p->'stores')))
      and (coalesce(jsonb_array_length(p->'provinces'), 0) = 0 or v.province in (select jsonb_array_elements_text(p->'provinces')))
      and (coalesce(jsonb_array_length(p->'cities'), 0) = 0 or v.city in (select jsonb_array_elements_text(p->'cities')))
      and exists (select 1 from public.order_lines lx where lx.version_id = v.id)
      and (
        exists (
          select 1 from public.order_fees f
          where f.deleted_at is null and f.no_pesanan = v.no_pesanan
        )
        or exists (
          select 1 from public.order_payments pay
          where pay.deleted_at is null and pay.no_pesanan = v.no_pesanan
        )
      )
      and (
        not v_line_filter
        or exists (
          select 1
          from public.order_lines l
          left join public.products pr on pr.sku = l.sku
          left join public.brands br on br.id = pr.brand_id
          where l.version_id = v.id
            and (v_q = '' or strpos(lower(concat_ws(' ', v.no_pesanan, l.sku, l.product_name, v.customer_name, v.store_name, v.city, v.channel)), v_q) > 0)
            and (coalesce(jsonb_array_length(p->'brands'), 0) = 0 or coalesce(br.name, '') in (select jsonb_array_elements_text(p->'brands')))
            and (coalesce(jsonb_array_length(p->'skus'), 0) = 0 or l.sku in (select jsonb_array_elements_text(p->'skus')))
        )
      )
  ),
  pays as materialized (
    select
      p.no_pesanan,
      sum(p.amount_rp) as pay_amount,
      sum(p.amount_rp) filter (where p.source = 'manual') as manual_amount,
      sum(p.amount_rp) filter (where p.source = 'template') as template_amount,
      max(p.paid_at) filter (where p.source = 'manual') as manual_paid_at,
      max(p.paid_at) filter (where p.source = 'template') as template_paid_at,
      max(p.method) filter (where p.source = 'manual') as method,
      max(p.note) filter (where p.source = 'manual') as note,
      coalesce(jsonb_agg(p.id::text) filter (where p.source = 'manual'), '[]'::jsonb) as payment_ids
    from public.order_payments p
    where p.deleted_at is null
      and p.no_pesanan in (select no_pesanan from selected_orders)
    group by p.no_pesanan
  ),
  fees as materialized (
    select f.no_pesanan
    from public.order_fees f
    where f.deleted_at is null
      and f.no_pesanan in (select no_pesanan from selected_orders)
    group by f.no_pesanan
  ),
  expanded as (
    select v.*, e.source
    from selected_orders v
    left join fees f on f.no_pesanan = v.no_pesanan
    left join pays pay on pay.no_pesanan = v.no_pesanan
    cross join lateral (
      select 'marketplace'::text as source
      where f.no_pesanan is not null or pay.template_amount is not null
      union all
      select 'manual'::text
      where pay.manual_amount is not null
    ) e
    where v_source = '' or e.source = v_source
  ),
  status_totals as materialized (
    select
      v.id,
      coalesce(sum(coalesce(l.revenue_per_unit, 0) * l.qty), 0) / v_div as net
    from selected_orders v
    join public.order_lines l on l.version_id = v.id
    where v_status <> ''
    group by v.id
  ),
  eligible as materialized (
    select e.*
    from expanded e
    left join pays pay on pay.no_pesanan = e.no_pesanan
    left join status_totals st on st.id = e.id
    where v_status = ''
      or (
        case
          when pay.pay_amount is not null and abs(pay.pay_amount - st.net) > 1 then 'paid_selisih'
          else 'paid'
        end
      ) = v_status
  ),
  paged as materialized (
    select e.*
    from eligible e
    order by e.order_day desc, e.no_pesanan, e.source
    offset v_page::bigint * v_size
    limit v_size
  )
  select jsonb_build_object(
    'total', (select count(*) from eligible),
    'page', v_page,
    'pages', greatest(1, ceil((select count(*) from eligible)::numeric / v_size)),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(t) order by t."orderDay" desc, t."noPesanan", t.source)
      from (
        select
          e.no_pesanan || ':' || e.source as key,
          e.no_pesanan as "noPesanan",
          to_char(e.order_day, 'YYYY-MM-DD') as "orderDay",
          to_char(
            case
              when e.source = 'marketplace' then coalesce((f.imported_at at time zone 'UTC')::date, pay.template_paid_at)
              else pay.manual_paid_at
            end,
            'YYYY-MM-DD'
          ) as "settledAt",
          e.channel,
          e.store_name as "storeName",
          e.source,
          case when e.source = 'marketplace' then coalesce(f.marketplace, '') else '' end as marketplace,
          n.net as revenue,
          case when e.source = 'marketplace' then pay.template_amount else pay.manual_amount end as received,
          case
            when e.source = 'marketplace' then case when pay.template_amount is null then null else pay.template_amount - n.net end
            else pay.manual_amount - n.net
          end as diff,
          case
            when pay.pay_amount is not null and abs(pay.pay_amount - n.net) > 1 then 'paid_selisih'
            else 'paid'
          end as "paymentStatus",
          case when e.source = 'manual' then coalesce(pay.method, '') else '' end as method,
          case when e.source = 'manual' then coalesce(pay.note, '') else '' end as note,
          case when e.source = 'manual' then coalesce(pay.payment_ids, '[]'::jsonb) else '[]'::jsonb end as "paymentIds"
        from paged e
        left join lateral (
          select max(ff.marketplace) as marketplace, max(i.created_at) as imported_at
          from public.order_fees ff
          left join public.fee_imports i on i.id = ff.import_id
          where ff.deleted_at is null and ff.no_pesanan = e.no_pesanan
        ) f on true
        left join pays pay on pay.no_pesanan = e.no_pesanan
        cross join lateral (
          select coalesce(sum(coalesce(l.revenue_per_unit, 0) * l.qty), 0) / v_div as net
          from public.order_lines l
          where l.version_id = e.id
        ) n
      ) t
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$function$;

revoke all on function public.settlements_page(jsonb) from public, anon;
grant execute on function public.settlements_page(jsonb) to authenticated, service_role;

create or replace function public.fee_report(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
set work_mem = '32MB'
set plan_cache_mode = force_custom_plan
as $function$
declare
  dfrom date := coalesce(nullif(p->>'from', '')::date, date '0001-01-01');
  dto date := coalesce(nullif(p->>'to', '')::date, date '9999-12-31');
  kind text := coalesce(p->>'kind', 'group');
  page_no integer := greatest(coalesce((p->>'page')::integer, 0), 0);
  size integer := least(greatest(coalesce((p->>'pageSize')::integer, 25), 1), 5000);
  result jsonb;
begin
  if kind not in ('affiliate', 'group', 'sku') then
    raise exception 'Jenis laporan biaya tidak dikenal.';
  end if;

  if kind = 'group' then
    with orders as materialized (
      select v.no_pesanan, v.channel, v.store_name, v.order_day
      from public.order_versions v
      where v.is_current
        and v.source not in ('cancel', 'manual_delete')
        and coalesce(v.data_status, 'active') = 'active'
        and v.order_day >= dfrom and v.order_day <= dto
        and (coalesce(jsonb_array_length(p->'channels'), 0) = 0 or v.channel in (select jsonb_array_elements_text(p->'channels')))
        and (coalesce(jsonb_array_length(p->'stores'), 0) = 0 or v.store_name in (select jsonb_array_elements_text(p->'stores')))
    ),
    shaped as (
      select
        jsonb_build_object(
          'channel', g.channel,
          'storeName', g.store_name,
          'feeGroup', g.fee_group,
          'amount', g.amount,
          'orders', g.orders
        ) as item,
        g.amount as sort_amount
      from (
        select o.channel, o.store_name, f.fee_group, sum(f.amount_rp) as amount, count(distinct o.no_pesanan) as orders
        from orders o
        join public.order_fees f on f.no_pesanan = o.no_pesanan and f.deleted_at is null
        group by o.channel, o.store_name, f.fee_group
      ) g
      where g.fee_group is not null
    ),
    counted as (
      select count(*) as total from shaped
    ),
    page as (
      select item, row_number() over (order by sort_amount desc nulls last) as n
      from shaped
      order by sort_amount desc nulls last
      offset page_no * size
      limit size
    )
    select jsonb_build_object(
      'total', coalesce((select total from counted), 0),
      'page', page_no,
      'pages', greatest(1, ceil(coalesce((select total from counted), 0)::numeric / size)),
      'rows', coalesce((select jsonb_agg(item order by n) from page), '[]'::jsonb)
    ) into result;
  elsif kind = 'affiliate' then
    with orders as materialized (
      select v.no_pesanan, v.channel, v.store_name, v.order_day
      from public.order_versions v
      where v.is_current
        and v.source not in ('cancel', 'manual_delete')
        and coalesce(v.data_status, 'active') = 'active'
        and v.order_day >= dfrom and v.order_day <= dto
        and (coalesce(jsonb_array_length(p->'channels'), 0) = 0 or v.channel in (select jsonb_array_elements_text(p->'channels')))
        and (coalesce(jsonb_array_length(p->'stores'), 0) = 0 or v.store_name in (select jsonb_array_elements_text(p->'stores')))
    ),
    shaped as (
      select
        jsonb_build_object(
          'noPesanan', a.no_pesanan,
          'channel', a.channel,
          'storeName', a.store_name,
          'day', to_char(a.order_day, 'YYYY-MM-DD'),
          'amount', a.amount,
          'feeName', a.fee_name
        ) as item,
        a.amount as sort_amount
      from (
        select
          o.no_pesanan,
          o.channel,
          o.store_name,
          o.order_day,
          sum(f.amount_rp) as amount,
          string_agg(distinct f.fee_name_original, ', ' order by f.fee_name_original) as fee_name
        from orders o
        join public.order_fees f on f.no_pesanan = o.no_pesanan and f.deleted_at is null and f.fee_group = 'Komisi afiliasi'
        group by o.no_pesanan, o.channel, o.store_name, o.order_day
        having sum(f.amount_rp) <> 0
      ) a
    ),
    counted as (
      select count(*) as total from shaped
    ),
    page as (
      select item, row_number() over (order by sort_amount desc nulls last) as n
      from shaped
      order by sort_amount desc nulls last
      offset page_no * size
      limit size
    )
    select jsonb_build_object(
      'total', coalesce((select total from counted), 0),
      'page', page_no,
      'pages', greatest(1, ceil(coalesce((select total from counted), 0)::numeric / size)),
      'rows', coalesce((select jsonb_agg(item order by n) from page), '[]'::jsonb)
    ) into result;
  else
    with orders as materialized (
      select v.no_pesanan, v.channel, v.store_name, v.order_day
      from public.order_versions v
      where v.is_current
        and v.source not in ('cancel', 'manual_delete')
        and coalesce(v.data_status, 'active') = 'active'
        and v.order_day >= dfrom and v.order_day <= dto
        and (coalesce(jsonb_array_length(p->'channels'), 0) = 0 or v.channel in (select jsonb_array_elements_text(p->'channels')))
        and (coalesce(jsonb_array_length(p->'stores'), 0) = 0 or v.store_name in (select jsonb_array_elements_text(p->'stores')))
    ),
    shaped as (
      select
        jsonb_build_object(
          'channel', s.channel,
          'storeName', s.store_name,
          'sku', s.sku,
          'amount', s.amount,
          'orders', s.orders
        ) as item,
        s.amount as sort_amount
      from (
        select o.channel, o.store_name, sf.sku, sum(sf.fee) as amount, count(distinct sf.no_pesanan) as orders
        from public.sku_fee_shares((select coalesce(array_agg(no_pesanan), '{}'::text[]) from orders), false) sf
        join orders o on o.no_pesanan = sf.no_pesanan
        group by o.channel, o.store_name, sf.sku
      ) s
      where s.sku is not null
    ),
    counted as (
      select count(*) as total from shaped
    ),
    page as (
      select item, row_number() over (order by sort_amount desc nulls last) as n
      from shaped
      order by sort_amount desc nulls last
      offset page_no * size
      limit size
    )
    select jsonb_build_object(
      'total', coalesce((select total from counted), 0),
      'page', page_no,
      'pages', greatest(1, ceil(coalesce((select total from counted), 0)::numeric / size)),
      'rows', coalesce((select jsonb_agg(item order by n) from page), '[]'::jsonb)
    ) into result;
  end if;

  return result;
end;
$function$;

revoke all on function public.fee_report(jsonb) from public, anon;
grant execute on function public.fee_report(jsonb) to authenticated, service_role;

-- Dedicated lightweight filter lookup for Settlement.
create or replace function public.settlement_options()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $function$
  with base as materialized (
    select distinct v.channel, v.store_name
    from public.order_versions v
    where v.is_current
      and v.source <> all (array['cancel'::text, 'manual_delete'::text])
      and coalesce(v.data_status, 'active') = 'active'
      and exists (select 1 from public.order_lines l where l.version_id = v.id)
  )
  select jsonb_build_object(
    'channels', coalesce((select jsonb_agg(x order by x) from (select distinct channel as x from base where channel <> '') c), '[]'::jsonb),
    'stores', coalesce((select jsonb_agg(x order by x) from (select distinct store_name as x from base where store_name <> '') s), '[]'::jsonb)
  );
$function$;

revoke all on function public.settlement_options() from public, anon;
grant execute on function public.settlement_options() to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
