-- Calculator history window and scenario name search.
-- Additive. Replaces calculator_history and calculator_scenarios from 0025
-- with CREATE OR REPLACE. Does not edit 0025. Does not change tables.
-- Does not touch batches or sales_lines. Packing cost stays inside the
-- scenario jsonb payload; rows without that key stay valid.
-- Apply by hand in the SQL Editor after 0027. Do not call /api/seed.
--
-- History reads only the previous 3 complete months (Jakarta), never the
-- whole order history. Selling price, discount, and marketing are each the
-- highest monthly value in that window, so they may come from different
-- months. Fee amounts are still allocated for only the newest covered
-- month of each channel, so the function stays inside the 8 second timeout.
--
--   select proname from pg_proc where proname in ('calculator_history', 'calculator_scenarios');

-- Last HPP is one lookup (effective_product_cost), not per line.
-- Coverage for the previous 3 complete months counts this SKU's orders against fee rows
-- by order id. Fee amounts are allocated only for the newest covered month
-- of each channel, so a heavy SKU does not spread fees across every month.
-- Selling price, seller discount, and marketing are chosen independently:
-- the highest monthly average in the 3-month window. Marketing spend for
-- those months is one store scan, grouped by month, not three scans.
-- There is no scan of older history.
-- Marketing percent is allocated ad spend divided by harga jual (unit_price x qty).
-- Fee percents use dashboard rules: reduces_profit, and GMV Max ad/voucher rows
-- stay out. Any fee row, including a zero-fee marker, counts as settlement.
-- Fixed rupiah = biaya proses pesanan + ongkir ditanggung penjual.
-- Order-level fees are spread by sales share, same weights as sku_fee_shares.
create or replace function public.calculator_history(p jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $hist$
declare
  v_sku text := nullif(btrim(coalesce(p->>'sku', '')), '');
  v_today date := (timezone('Asia/Jakarta', now()))::date;
  v_month date := date_trunc('month', v_today)::date;
  v_from date := null;
  v_to date := null;
  v_fee_from date := (date_trunc('month', v_today)::date - interval '3 months')::date;
  v_fee_to date := (date_trunc('month', v_today)::date - interval '1 day')::date;
  v_fallback boolean := false;
  v_open boolean := true;
  v_name text := '';
  v_dpp numeric;
  v_period date;
  v_carried boolean := false;
  v_qty numeric := 0;
  v_orders integer := 0;
  v_net numeric := 0;
  v_gross numeric := 0;
  v_price_base numeric := 0;
  v_mkt_spend numeric := null;
  v_mkt_base numeric := null;
  v_mkt_best numeric := null;
  v_mkt_item jsonb;
  v_item_base numeric;
  v_fee_months jsonb := '[]'::jsonb;
  v_sales_months jsonb := '[]'::jsonb;
  result jsonb;
begin
  perform set_config('work_mem', '16MB', true);

  if v_sku is null then
    return jsonb_build_object(
      'sku', null,
      'name', '',
      'feeMonths', '[]'::jsonb,
      'orders', 0,
      'qty', 0,
      'windowFallback', false,
      'historyRule', 'highest-per-field-3m'
    );
  end if;

  select coalesce(nullif(pr.name, ''), '')
    into v_name
  from public.products pr
  where pr.sku = v_sku;

  select c.unit_cost, c.period_month, coalesce(c.carried, false)
    into v_dpp, v_period, v_carried
  from public.effective_product_cost(v_sku, v_today) c;

  drop table if exists pg_temp.calc_hist_orders;
  create temp table pg_temp.calc_hist_orders (
    no_pesanan text,
    month date,
    channel text,
    store_name text,
    revenue numeric,
    price_base numeric,
    gross numeric,
    qty numeric,
    has_fee boolean
  ) on commit drop;

  insert into pg_temp.calc_hist_orders
  select
    v.no_pesanan,
    date_trunc('month', v.order_day)::date,
    public.calculator_channel_key(v.channel),
    v.store_name,
    sum(coalesce(l.revenue_per_unit, 0) * l.qty),
    sum(coalesce(l.unit_price, 0) * l.qty),
    sum(coalesce(l.sub_total, 0)),
    sum(l.qty),
    exists (
      select 1 from public.order_fees f
      where f.deleted_at is null and f.no_pesanan = v.no_pesanan
    )
  from public.order_lines l
  join public.order_versions v on v.id = l.version_id
  where l.sku = v_sku
    and v.is_current
    and v.order_day >= v_fee_from
    and v.order_day <= v_fee_to
    and v.source not in ('cancel', 'manual_delete')
    and coalesce(v.data_status, 'active') = 'active'
    and coalesce(v.status, '') not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL')
  group by v.no_pesanan, date_trunc('month', v.order_day)::date, public.calculator_channel_key(v.channel), v.store_name;

  if not exists (select 1 from pg_temp.calc_hist_orders) then
    v_open := false;
    v_from := null;
    v_to := null;
    v_fallback := false;
  else
    v_open := true;
    v_from := v_fee_from;
    v_to := v_fee_to;
    v_fallback := false;
    select
      coalesce(sum(qty), 0),
      coalesce(sum(revenue), 0),
      coalesce(sum(gross), 0),
      coalesce(sum(price_base), 0),
      count(*)
    into v_qty, v_net, v_gross, v_price_base, v_orders
    from pg_temp.calc_hist_orders;
  end if;

  drop table if exists pg_temp.calc_hist_pick;
  create temp table pg_temp.calc_hist_pick (
    channel text,
    month date
  ) on commit drop;

  insert into pg_temp.calc_hist_pick
  select distinct on (channel) channel, month
  from (
    select channel, month, count(*) as orders, count(*) filter (where has_fee) as orders_with_fees
    from pg_temp.calc_hist_orders
    where channel <> ''
    group by channel, month
  ) cov
  where orders > 0 and orders_with_fees::numeric / orders >= 0.5
  order by channel, month desc;

  drop table if exists pg_temp.calc_hist_fees;
  create temp table pg_temp.calc_hist_fees (
    channel text,
    month date,
    admin_rp numeric,
    pay_rp numeric,
    service_rp numeric,
    fixed_rp numeric,
    affiliate_rp numeric
  ) on commit drop;

  if exists (select 1 from pg_temp.calc_hist_pick) then
    drop table if exists pg_temp.calc_hist_targets;
    create temp table pg_temp.calc_hist_targets (
      no_pesanan text primary key,
      channel text,
      month date
    ) on commit drop;

    insert into pg_temp.calc_hist_targets (no_pesanan, channel, month)
    select distinct on (o.no_pesanan) o.no_pesanan, o.channel, o.month
    from pg_temp.calc_hist_orders o
    join pg_temp.calc_hist_pick p on p.channel = o.channel and p.month = o.month
    order by o.no_pesanan;
    analyze pg_temp.calc_hist_targets;

    insert into pg_temp.calc_hist_fees
    with lines as (
      select v.no_pesanan, l.sku,
        sum(coalesce(l.revenue_per_unit, 0) * l.qty) as revenue,
        sum(l.qty) as qty
      from pg_temp.calc_hist_targets o
      join public.order_versions v on v.no_pesanan = o.no_pesanan and v.is_current
      join public.order_lines l on l.version_id = v.id
      group by v.no_pesanan, l.sku
    ),
    order_rev as (
      select no_pesanan, sum(revenue) as revenue, sum(qty) as qty, count(*) as n
      from lines
      group by no_pesanan
    ),
    sku_share as (
      select l.no_pesanan,
        case
          when o.revenue <> 0 then l.revenue / o.revenue
          when o.qty <> 0 then l.qty / o.qty
          else 1.0 / o.n
        end as share
      from (
        select no_pesanan, sum(revenue) as revenue, sum(qty) as qty
        from lines
        where sku = v_sku
        group by no_pesanan
      ) l
      join order_rev o on o.no_pesanan = l.no_pesanan
    ),
    fee_rows as (
      select f.no_pesanan, nullif(btrim(f.sku), '') as sku, f.fee_group, sum(f.amount_rp) as amount
      from public.order_fees f
      join pg_temp.calc_hist_targets o on o.no_pesanan = f.no_pesanan
      where f.deleted_at is null
        and f.reduces_profit
        and lower(btrim(coalesce(f.fee_name_original, ''))) not in ('biaya iklan gmv max', 'voucher gmv max')
        and btrim(coalesce(f.fee_name_original, '')) <> 'Penyelesaian tanpa biaya'
      group by f.no_pesanan, nullif(btrim(f.sku), ''), f.fee_group
    ),
    shared as (
      select f.no_pesanan, f.fee_group, sum(f.amount) as amount
      from fee_rows f
      left join lines l on l.no_pesanan = f.no_pesanan and l.sku = f.sku
      where f.sku is distinct from v_sku
        and (f.sku is null or l.no_pesanan is null)
      group by f.no_pesanan, f.fee_group
    ),
    allocated as (
      select f.no_pesanan, f.fee_group, sum(f.amount) as amount
      from fee_rows f
      where f.sku = v_sku
      group by f.no_pesanan, f.fee_group
      union all
      select s.no_pesanan, s.fee_group, s.amount * sh.share
      from shared s
      join sku_share sh on sh.no_pesanan = s.no_pesanan
    )
    select
      o.channel,
      o.month,
      coalesce(sum(a.amount) filter (where a.fee_group = 'Komisi'), 0),
      coalesce(sum(a.amount) filter (where a.fee_group = 'Biaya pembayaran'), 0),
      coalesce(sum(a.amount) filter (where a.fee_group = 'Biaya layanan/program'), 0),
      coalesce(sum(a.amount) filter (where a.fee_group in ('Biaya proses pesanan', 'Ongkir ditanggung penjual')), 0),
      coalesce(sum(a.amount) filter (where a.fee_group = 'Komisi afiliasi'), 0)
    from allocated a
    join pg_temp.calc_hist_targets o on o.no_pesanan = a.no_pesanan
    group by o.channel, o.month;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'channel', c.channel,
    'month', to_char(c.month, 'YYYY-MM-DD'),
    'orders', c.orders,
    'ordersWithFees', c.orders_with_fees,
    'revenue', round(c.revenue, 2),
    'adminRp', round(coalesce(f.admin_rp, 0), 2),
    'paymentRp', round(coalesce(f.pay_rp, 0), 2),
    'serviceRp', round(coalesce(f.service_rp, 0), 2),
    'fixedRp', round(coalesce(f.fixed_rp, 0), 2),
    'affiliateRp', round(coalesce(f.affiliate_rp, 0), 2)
  ) order by c.month desc, c.channel), '[]'::jsonb)
  into v_fee_months
  from (
    select channel, month,
      count(*) as orders,
      count(*) filter (where has_fee) as orders_with_fees,
      coalesce(sum(revenue), 0) as revenue
    from pg_temp.calc_hist_orders
    where channel <> ''
    group by channel, month
  ) c
  left join pg_temp.calc_hist_fees f on f.channel = c.channel and f.month = c.month;

  drop table if exists pg_temp.calc_hist_mkt;
  create temp table pg_temp.calc_hist_mkt (
    month date primary key,
    spend numeric
  ) on commit drop;

  if v_open and exists (
    select 1 from public.marketing_spend m
    where m.deleted_at is null
      and m.period_end >= v_fee_from
      and m.period_start <= v_fee_to
      and lower(btrim(m.store_name)) in (
        select distinct lower(btrim(store_name))
        from pg_temp.calc_hist_orders
        where btrim(coalesce(store_name, '')) <> ''
      )
  ) then
    insert into pg_temp.calc_hist_mkt (month, spend)
    with months as (
      select distinct month,
        (month + interval '1 month' - interval '1 day')::date as month_end
      from pg_temp.calc_hist_orders
    ),
    stores as (
      select distinct o.month, lower(btrim(o.store_name)) as store_key
      from pg_temp.calc_hist_orders o
      where btrim(coalesce(o.store_name, '')) <> ''
    ),
    sku_store as (
      select o.month, lower(btrim(o.store_name)) as store_key, o.channel, sum(o.revenue) as sku_revenue
      from pg_temp.calc_hist_orders o
      where o.channel <> ''
      group by 1, 2, 3
    ),
    store_rev as (
      select date_trunc('month', v.order_day)::date as month,
        lower(btrim(v.store_name)) as store_key,
        public.calculator_channel_key(v.channel) as channel,
        sum(coalesce(l.revenue_per_unit, 0) * l.qty) as revenue
      from public.order_versions v
      join public.order_lines l on l.version_id = v.id
      where v.is_current
        and v.order_day >= v_fee_from
        and v.order_day <= v_fee_to
        and v.source not in ('cancel', 'manual_delete')
        and coalesce(v.data_status, 'active') = 'active'
        and coalesce(v.status, '') not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL')
        and exists (
          select 1 from stores s
          where s.store_key = lower(btrim(v.store_name))
            and s.month = date_trunc('month', v.order_day)::date
        )
      group by 1, 2, 3
    ),
    spend as (
      select mo.month,
        lower(btrim(m.store_name)) as store_key,
        lower(btrim(m.platform)) as platform,
        sum(
          m.spend * (
            greatest(0, (least(m.period_end, mo.month_end) - greatest(m.period_start, mo.month) + 1))::numeric
            / greatest(1, (m.period_end - m.period_start + 1))::numeric
          )
        ) as spend
      from months mo
      join public.marketing_spend m
        on m.deleted_at is null
       and m.period_end >= mo.month
       and m.period_start <= mo.month_end
      join stores s
        on s.month = mo.month
       and s.store_key = lower(btrim(m.store_name))
      group by 1, 2, 3
    ),
    allocated_mkt as (
      select s.month, s.store_key, 'Shopee'::text as channel, s.spend
      from spend s
      where s.platform in ('shopee ads', 'cpas', 'meta ads')
      union all
      select s.month, s.store_key, 'Lazada'::text, s.spend
      from spend s
      where s.platform = 'lazada ads'
      union all
      select s.month, s.store_key, 'Blibli'::text, s.spend
      from spend s
      where s.platform = 'blibli ads'
      union all
      select s.month, s.store_key, r.channel,
        case
          when sum(r.revenue) over (partition by s.month, s.store_key, s.platform) = 0 then 0
          else s.spend * r.revenue / sum(r.revenue) over (partition by s.month, s.store_key, s.platform)
        end
      from spend s
      join store_rev r
        on r.month = s.month
       and r.store_key = s.store_key
       and r.channel in ('TikTok Shop', 'Tokopedia')
      where s.platform = 'tiktok ads' or s.platform like '%gmv%'
    ),
    mkt_channel as (
      select month, store_key, channel, sum(spend) as spend
      from allocated_mkt
      group by 1, 2, 3
    )
    select ss.month,
      coalesce(sum(coalesce(ch.spend, 0) * ss.sku_revenue / sr.revenue) filter (where sr.revenue > 0), 0)
    from sku_store ss
    join store_rev sr
      on sr.month = ss.month
     and sr.store_key = ss.store_key
     and sr.channel = ss.channel
    left join mkt_channel ch
      on ch.month = ss.month
     and ch.store_key = ss.store_key
     and ch.channel = ss.channel
    group by ss.month;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'month', to_char(m.month, 'YYYY-MM-DD'),
    'qty', m.qty,
    'orders', m.orders,
    'net', round(m.net, 2),
    'gross', round(m.gross, 2),
    'priceBase', round(m.price_base, 2),
    'marketingSpend', case when k.month is null then null::numeric else round(coalesce(k.spend, 0), 2) end
  ) order by m.month), '[]'::jsonb)
  into v_sales_months
  from (
    select month,
      coalesce(sum(qty), 0) as qty,
      count(*)::integer as orders,
      coalesce(sum(revenue), 0) as net,
      coalesce(sum(gross), 0) as gross,
      coalesce(sum(price_base), 0) as price_base
    from pg_temp.calc_hist_orders
    group by month
  ) m
  left join pg_temp.calc_hist_mkt k on k.month = m.month;


  if coalesce(v_name, '') = '' then
    select l.product_name
      into v_name
    from public.order_lines l
    join public.order_versions v on v.id = l.version_id
    where l.sku = v_sku
      and v.is_current
      and coalesce(l.product_name, '') <> ''
      and v.order_day >= v_fee_from
      and v.order_day <= v_fee_to
    group by l.product_name
    order by count(*) desc, l.product_name
    limit 1;
  end if;
  v_name := coalesce(v_name, '');

  -- Top-level price and discount stay window blends. Marketing uses the same
  -- highest month the app picks from salesMonths. No extra table scan.
  for v_mkt_item in
    select value from jsonb_array_elements(coalesce(v_sales_months, '[]'::jsonb))
  loop
    if v_mkt_item->'marketingSpend' is null or jsonb_typeof(v_mkt_item->'marketingSpend') = 'null' then
      continue;
    end if;
    if coalesce((v_mkt_item->>'priceBase')::numeric, 0) > 0 then
      v_item_base := (v_mkt_item->>'priceBase')::numeric;
    elsif coalesce((v_mkt_item->>'gross')::numeric, 0) > 0 then
      v_item_base := (v_mkt_item->>'gross')::numeric;
    else
      continue;
    end if;
    if v_mkt_best is null or (v_mkt_item->>'marketingSpend')::numeric / v_item_base >= v_mkt_best then
      v_mkt_best := (v_mkt_item->>'marketingSpend')::numeric / v_item_base;
      v_mkt_spend := (v_mkt_item->>'marketingSpend')::numeric;
      v_mkt_base := v_item_base;
    end if;
  end loop;

  result := jsonb_build_object(
    'sku', v_sku,
    'name', v_name,
    'hpp', case when v_dpp is null then null else to_jsonb(round(v_dpp * 1.11)) end,
    'dpp', case when v_dpp is null then null else to_jsonb(v_dpp) end,
    'hppPeriod', case when v_period is null then null else to_jsonb(to_char(v_period, 'YYYY-MM-DD')) end,
    'hppCarried', coalesce(v_carried, false),
    'avgSellingPrice', case
      when v_qty > 0 and v_price_base > 0 then to_jsonb(round(v_price_base / v_qty, 2))
      when v_qty > 0 and v_gross > 0 then to_jsonb(round(v_gross / v_qty, 2))
      else null
    end,
    'avgDiscountPct', case
      when v_gross > 0 then to_jsonb(round(greatest((v_gross - v_net) / v_gross * 100, 0), 4))
      else null
    end,
    'marketingSpend', case when v_mkt_spend is null then null else to_jsonb(round(v_mkt_spend, 2)) end,
    'marketingPriceBase', case when v_mkt_best is null then null else to_jsonb(round(v_mkt_base, 2)) end,
    'windowFrom', case when v_open then to_jsonb(to_char(v_from, 'YYYY-MM-DD')) else null end,
    'windowTo', case when v_open then to_jsonb(to_char(v_to, 'YYYY-MM-DD')) else null end,
    'windowFallback', v_fallback,
    'historyRule', 'highest-per-field-3m',
    'salesMonths', v_sales_months,
    'qty', coalesce(v_qty, 0),
    'orders', coalesce(v_orders, 0),
    'feeMonths', v_fee_months
  );
  return result;
end;
$hist$;

create or replace function public.calculator_scenarios(p jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_action text := lower(btrim(coalesce(p->>'action', 'list')));
  v_limit integer := 25;
  v_offset integer := 0;
  v_id uuid;
  v_name text;
  v_sku text;
  v_actor text := left(coalesce(p->>'actor', ''), 200);
  v_payload jsonb;
  v_total integer;
  v_rows jsonb;
  v_count integer;
  v_q text := '';
  v_like text := '%';
begin
  if v_action = 'list' then
    v_limit := least(greatest(coalesce((p->>'limit')::integer, 25), 1), 200);
    v_offset := greatest(coalesce((p->>'offset')::integer, 0), 0);
    v_q := left(btrim(coalesce(p->>'q', '')), 80);
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    select count(*) into v_total
    from public.calculator_scenarios
    where deleted_at is null
      and (v_q = '' or name ilike v_like escape '\');
    select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_rows
    from (
      select
        id,
        name,
        sku,
        payload,
        created_by as "createdBy",
        created_at as "createdAt",
        updated_at as "updatedAt"
      from public.calculator_scenarios
      where deleted_at is null
        and (v_q = '' or name ilike v_like escape '\')
      order by updated_at desc, id desc
      limit v_limit offset v_offset
    ) x;
    return jsonb_build_object('rows', coalesce(v_rows, '[]'::jsonb), 'total', v_total);
  elsif v_action = 'delete' then
    begin
      v_id := nullif(btrim(coalesce(p->>'id', '')), '')::uuid;
    exception when invalid_text_representation then
      raise exception 'Skenario tidak ditemukan';
    end;
    if v_id is null then
      raise exception 'Skenario tidak ditemukan';
    end if;
    if not exists (
      select 1 from public.calculator_scenarios
      where id = v_id and deleted_at is null
    ) then
      raise exception 'Skenario tidak ditemukan';
    end if;
    update public.calculator_scenarios
      set deleted_at = now(), deleted_by = v_actor, updated_at = now()
      where id = v_id
        and deleted_at is null
        and (
          coalesce(p->>'allowAny', '') in ('1', 'true', 't')
          or lower(created_by) = lower(v_actor)
        );
    get diagnostics v_count = row_count;
    if v_count = 0 then
      raise exception 'Hanya pembuat skenario atau admin yang boleh menghapus';
    end if;
    return jsonb_build_object('ok', true);
  elsif v_action = 'save' then
    v_name := btrim(coalesce(p->>'name', ''));
    if char_length(v_name) < 1 or char_length(v_name) > 160 then
      raise exception 'Nama skenario 1–160 karakter';
    end if;
    v_payload := p->'input';
    if v_payload is null or jsonb_typeof(v_payload) <> 'object' then
      raise exception 'Data skenario tidak valid';
    end if;
    if octet_length(v_payload::text) > 100000 then
      raise exception 'Data skenario terlalu besar';
    end if;
    v_sku := nullif(btrim(coalesce(p->>'sku', '')), '');
    begin
      v_id := nullif(btrim(coalesce(p->>'id', '')), '')::uuid;
    exception when invalid_text_representation then
      v_id := null;
    end;
    if v_id is not null and exists (
      select 1 from public.calculator_scenarios where id = v_id and deleted_at is null
    ) then
      update public.calculator_scenarios
        set name = v_name, sku = v_sku, payload = v_payload, updated_at = now()
        where id = v_id;
    else
      insert into public.calculator_scenarios (name, sku, payload, created_by)
      values (v_name, v_sku, v_payload, v_actor)
      returning id into v_id;
    end if;
    return jsonb_build_object('ok', true, 'id', v_id);
  else
    raise exception 'Aksi tidak dikenal';
  end if;
end;
$$;

revoke all on function public.calculator_history(jsonb) from public, anon, authenticated;
grant execute on function public.calculator_history(jsonb) to service_role;

revoke all on function public.calculator_scenarios(jsonb) from public, anon, authenticated;
grant execute on function public.calculator_scenarios(jsonb) to service_role;
