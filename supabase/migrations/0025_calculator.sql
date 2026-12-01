-- Calculator: historical prefill for a profit simulation, plus saved scenarios.
-- Additive only. Does not replace orders_page, dashboard_report, or sku_fee_shares.
-- Does not touch batches or sales_lines. Scenarios are soft-deleted.
-- Apply by hand in the Supabase SQL Editor after 0020. Do not call /api/seed.
--
--   select proname from pg_proc where proname in ('calculator_history', 'calculator_scenarios');
--   select to_regclass('public.calculator_scenarios');

create or replace function public.calculator_channel_key(p_channel text)
returns text
language sql
immutable
parallel safe
set search_path = public
as $$
  select case
    when p_channel is null or btrim(p_channel) = '' then ''
    when position('tokopedia' in lower(p_channel)) > 0 then 'Tokopedia'
    when position('tiktok' in lower(p_channel)) > 0 then 'TikTok Shop'
    when position('shopee' in lower(p_channel)) > 0 then 'Shopee'
    when position('lazada' in lower(p_channel)) > 0 then 'Lazada'
    when position('blibli' in lower(p_channel)) > 0 or position('bli bli' in lower(p_channel)) > 0 then 'Blibli'
    else btrim(p_channel)
  end;
$$;

create table if not exists public.calculator_scenarios (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sku text,
  payload jsonb not null default '{}'::jsonb,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by text,
  constraint calculator_scenarios_name_len check (char_length(btrim(name)) between 1 and 160),
  constraint calculator_scenarios_payload_object check (jsonb_typeof(payload) = 'object')
);

create index if not exists calculator_scenarios_active_idx
  on public.calculator_scenarios (updated_at desc)
  where deleted_at is null;

alter table public.calculator_scenarios enable row level security;
revoke all on public.calculator_scenarios from public, anon, authenticated;
grant select, insert, update on public.calculator_scenarios to service_role;

drop policy if exists "service calculator scenarios" on public.calculator_scenarios;
create policy "service calculator scenarios" on public.calculator_scenarios
  for all to service_role
  using (true)
  with check (true);

-- Last HPP (DPP x 1.11), last month's average selling price and discount.
-- Marketing percent is allocated ad spend divided by harga jual (unit_price x qty),
-- the same base the calculator multiplies. It is not spend / line_revenue.
-- Fee percents are NOT taken from a sales month that has no settlement.
-- feeMonths lists each channel-month in the previous 6 calendar months.
-- The app keeps a month only when fee rows cover at least half of its orders,
-- and it does not prefill a channel when no such month exists.
-- Amounts still follow dashboard profit rules: reduces_profit, and GMV Max
-- ad/voucher rows stay out because that spend is already marketing.
-- A settlement row of any name counts toward coverage, including a zero-fee marker.
-- Fixed rupiah = biaya proses pesanan + ongkir ditanggung penjual.
-- Order-level fees are spread by sales share, same weights as sku_fee_shares.
create or replace function public.calculator_history(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_sku text := nullif(btrim(coalesce(p->>'sku', '')), '');
  v_today date := (timezone('Asia/Jakarta', now()))::date;
  v_month date := date_trunc('month', v_today)::date;
  v_from date := (date_trunc('month', v_today)::date - interval '1 month')::date;
  v_to date := (date_trunc('month', v_today)::date - interval '1 day')::date;
  v_fallback boolean := false;
  v_open boolean := true;
  v_name text := '';
  v_fee_from date;
  v_fee_to date;
  v_dpp numeric;
  v_period date;
  v_carried boolean := false;
  result jsonb;
begin
  v_fee_from := (v_month - interval '6 months')::date;
  v_fee_to := (v_month - interval '1 day')::date;

  if v_sku is null then
    return jsonb_build_object(
      'sku', null,
      'name', '',
      'channels', '[]'::jsonb,
      'orders', 0,
      'qty', 0,
      'windowFallback', false
    );
  end if;

  if not exists (
    select 1
    from public.v_sales_current s
    where s.sku = v_sku
      and s.order_day between v_from and v_to
      and upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
  ) then
    select date_trunc('month', max(s.order_day))::date
      into v_from
    from public.v_sales_current s
    where s.sku = v_sku
      and upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED';
    if v_from is null then
      v_open := false;
      v_to := null;
    else
      v_to := (v_from + interval '1 month' - interval '1 day')::date;
      v_fallback := v_from <> (v_month - interval '1 month')::date;
    end if;
  end if;

  select coalesce(nullif(pr.name, ''), '')
    into v_name
  from public.products pr
  where pr.sku = v_sku;

  if coalesce(v_name, '') = '' then
    select s.product_name
      into v_name
    from public.v_sales_current s
    where s.sku = v_sku
      and coalesce(s.product_name, '') <> ''
    group by s.product_name
    order by count(*) desc, s.product_name
    limit 1;
  end if;
  v_name := coalesce(v_name, '');

  select c.unit_cost, c.period_month, coalesce(c.carried, false)
    into v_dpp, v_period, v_carried
  from public.effective_product_cost(v_sku, v_today) c;

  with sku_orders as (
    select distinct s.no_pesanan
    from public.v_sales_current s
    where s.sku = v_sku
      and s.order_day between v_fee_from and v_fee_to
      and upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
  ),
  settled as (
    select distinct f.no_pesanan
    from public.order_fees f
    join sku_orders o on o.no_pesanan = f.no_pesanan
    where f.deleted_at is null
  ),
  lines as (
    select
      s.no_pesanan,
      public.calculator_channel_key(s.channel) as channel,
      s.store_name,
      s.sku,
      min(s.order_day) as order_day,
      sum(coalesce(s.line_revenue, 0)) as revenue,
      sum(coalesce(s.line_qty, 0)) as qty
    from public.v_sales_current s
    join sku_orders o on o.no_pesanan = s.no_pesanan
    where upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
    group by s.no_pesanan, public.calculator_channel_key(s.channel), s.store_name, s.sku
  ),
  order_rev as (
    select no_pesanan, sum(revenue) as revenue, sum(qty) as qty, count(*) as n
    from lines
    group by no_pesanan
  ),
  sku_share as (
    select
      l.no_pesanan,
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
    select
      f.no_pesanan,
      nullif(btrim(f.sku), '') as sku,
      f.fee_group,
      sum(f.amount_rp) as amount
    from public.order_fees f
    join sku_orders o on o.no_pesanan = f.no_pesanan
    where f.deleted_at is null
      and f.reduces_profit
      and lower(btrim(coalesce(f.fee_name_original, ''))) not in ('biaya iklan gmv max', 'voucher gmv max')
      and btrim(coalesce(f.fee_name_original, '')) <> 'Penyelesaian tanpa biaya'
    group by f.no_pesanan, nullif(btrim(f.sku), ''), f.fee_group
  ),
  allocated as (
    select f.no_pesanan, f.fee_group, sum(f.amount) as amount
    from fee_rows f
    where f.sku = v_sku
    group by f.no_pesanan, f.fee_group
    union all
    select f.no_pesanan, f.fee_group, sum(f.amount) * sh.share as amount
    from fee_rows f
    join sku_share sh on sh.no_pesanan = f.no_pesanan
    where f.sku is distinct from v_sku
      and (
        f.sku is null
        or not exists (
          select 1 from lines l
          where l.no_pesanan = f.no_pesanan and l.sku = f.sku
        )
      )
    group by f.no_pesanan, f.fee_group, sh.share
  ),
  fee_by_order as (
    select
      no_pesanan,
      coalesce(sum(amount) filter (where fee_group = 'Komisi'), 0) as admin_rp,
      coalesce(sum(amount) filter (where fee_group = 'Biaya pembayaran'), 0) as pay_rp,
      coalesce(sum(amount) filter (where fee_group = 'Biaya layanan/program'), 0) as service_rp,
      coalesce(sum(amount) filter (where fee_group = 'Biaya proses pesanan'), 0) as process_rp,
      coalesce(sum(amount) filter (where fee_group = 'Ongkir ditanggung penjual'), 0) as ship_rp,
      coalesce(sum(amount) filter (where fee_group = 'Komisi afiliasi'), 0) as affiliate_rp
    from allocated
    group by no_pesanan
  ),
  sku_channel as (
    select
      no_pesanan,
      coalesce(nullif(min(channel), ''), '') as channel,
      date_trunc('month', min(order_day))::date as month,
      sum(revenue) as revenue,
      sum(qty) as qty
    from lines
    where sku = v_sku
    group by no_pesanan
  ),
  per_month as (
    select
      c.channel,
      c.month,
      sum(c.revenue) as revenue,
      count(*) as orders,
      count(*) filter (where st.no_pesanan is not null) as orders_with_fees,
      coalesce(sum(f.admin_rp), 0) as admin_rp,
      coalesce(sum(f.pay_rp), 0) as pay_rp,
      coalesce(sum(f.service_rp), 0) as service_rp,
      coalesce(sum(coalesce(f.process_rp, 0) + coalesce(f.ship_rp, 0)), 0) as fixed_rp,
      coalesce(sum(f.affiliate_rp), 0) as affiliate_rp
    from sku_channel c
    left join fee_by_order f on f.no_pesanan = c.no_pesanan
    left join settled st on st.no_pesanan = c.no_pesanan
    where c.channel <> ''
    group by c.channel, c.month
  ),
  price_stats as (
    select
      coalesce(sum(s.line_qty), 0) as qty,
      coalesce(sum(s.line_revenue), 0) as net,
      coalesce(sum(s.sub_total), 0) as gross,
      coalesce(sum(coalesce(s.unit_price, 0) * s.line_qty), 0) as price_base,
      count(distinct s.no_pesanan) as orders
    from public.v_sales_current s
    where v_open
      and s.sku = v_sku
      and s.order_day between v_from and v_to
      and upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
  ),
  sku_store as (
    select
      lower(btrim(s.store_name)) as store_key,
      public.calculator_channel_key(s.channel) as channel,
      sum(coalesce(s.line_revenue, 0)) as sku_revenue
    from public.v_sales_current s
    where v_open
      and s.sku = v_sku
      and s.order_day between v_from and v_to
      and upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
      and public.calculator_channel_key(s.channel) <> ''
    group by 1, 2
  ),
  store_rev as (
    select
      lower(btrim(s.store_name)) as store_key,
      public.calculator_channel_key(s.channel) as channel,
      sum(coalesce(s.line_revenue, 0)) as revenue
    from public.v_sales_current s
    where v_open
      and s.order_day between v_from and v_to
      and upper(btrim(coalesce(s.status, ''))) not like 'CANCEL%'
      and upper(btrim(coalesce(s.status, ''))) <> 'RETURNED'
      and lower(btrim(s.store_name)) in (select store_key from sku_store)
    group by 1, 2
  ),
  spend as (
    select
      lower(btrim(m.store_name)) as store_key,
      lower(btrim(m.platform)) as platform,
      sum(
        m.spend * (
          greatest(0, (least(m.period_end, v_to) - greatest(m.period_start, v_from) + 1))::numeric
          / greatest(1, (m.period_end - m.period_start + 1))::numeric
        )
      ) as spend
    from public.marketing_spend m
    where v_open
      and m.deleted_at is null
      and m.period_end >= v_from
      and m.period_start <= v_to
      and lower(btrim(m.store_name)) in (select store_key from sku_store)
    group by 1, 2
  ),
  allocated_mkt as (
    select s.store_key, 'Shopee'::text as channel, s.spend
    from spend s
    where s.platform in ('shopee ads', 'cpas', 'meta ads')
    union all
    select s.store_key, 'Lazada'::text, s.spend
    from spend s
    where s.platform = 'lazada ads'
    union all
    select s.store_key, 'Blibli'::text, s.spend
    from spend s
    where s.platform = 'blibli ads'
    union all
    select
      s.store_key,
      r.channel,
      case
        when sum(r.revenue) over (partition by s.store_key, s.platform) = 0 then 0
        else s.spend * r.revenue / sum(r.revenue) over (partition by s.store_key, s.platform)
      end as spend
    from spend s
    join store_rev r
      on r.store_key = s.store_key
     and r.channel in ('TikTok Shop', 'Tokopedia')
    where s.platform = 'tiktok ads' or s.platform like '%gmv%'
  ),
  mkt_channel as (
    select store_key, channel, sum(spend) as spend
    from allocated_mkt
    group by 1, 2
  ),
  mkt as (
    select
      case
        when not exists (select 1 from allocated_mkt) then null
        else coalesce(sum(coalesce(ch.spend, 0) * ss.sku_revenue / sr.revenue) filter (where sr.revenue > 0), 0)
      end as spend
    from sku_store ss
    join store_rev sr on sr.store_key = ss.store_key and sr.channel = ss.channel
    left join mkt_channel ch on ch.store_key = ss.store_key and ch.channel = ss.channel
  )
  select jsonb_build_object(
    'sku', v_sku,
    'name', v_name,
    'hpp', case when v_dpp is null then null else to_jsonb(round(v_dpp * 1.11)) end,
    'dpp', case when v_dpp is null then null else to_jsonb(v_dpp) end,
    'hppPeriod', case when v_period is null then null else to_jsonb(to_char(v_period, 'YYYY-MM-DD')) end,
    'hppCarried', v_carried,
    'avgSellingPrice', (
      select case
        when qty > 0 and price_base > 0 then to_jsonb(round(price_base / qty, 2))
        when qty > 0 and gross > 0 then to_jsonb(round(gross / qty, 2))
        else null
      end
      from price_stats
    ),
    'avgDiscountPct', (
      select case
        when gross > 0 then to_jsonb(round(greatest((gross - net) / gross * 100, 0), 4))
        else null
      end
      from price_stats
    ),
    'marketingSpend', (select case when spend is null then null else to_jsonb(round(spend, 2)) end from mkt),
    'marketingPriceBase', (
      select case
        when price_base > 0 then to_jsonb(round(price_base, 2))
        when gross > 0 then to_jsonb(round(gross, 2))
        else null
      end
      from price_stats
    ),
    'windowFrom', case when v_open then to_jsonb(to_char(v_from, 'YYYY-MM-DD')) else null end,
    'windowTo', case when v_open then to_jsonb(to_char(v_to, 'YYYY-MM-DD')) else null end,
    'windowFallback', v_fallback,
    'qty', coalesce((select qty from price_stats), 0),
    'orders', coalesce((select orders from price_stats), 0),
    'feeMonths', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel', channel,
        'month', to_char(month, 'YYYY-MM-DD'),
        'orders', orders,
        'ordersWithFees', orders_with_fees,
        'revenue', round(revenue, 2),
        'adminRp', round(admin_rp, 2),
        'paymentRp', round(pay_rp, 2),
        'serviceRp', round(service_rp, 2),
        'fixedRp', round(fixed_rp, 2),
        'affiliateRp', round(affiliate_rp, 2)
      ) order by month desc, channel)
      from per_month
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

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
begin
  if v_action = 'list' then
    v_limit := least(greatest(coalesce((p->>'limit')::integer, 25), 1), 200);
    v_offset := greatest(coalesce((p->>'offset')::integer, 0), 0);
    select count(*) into v_total
    from public.calculator_scenarios
    where deleted_at is null;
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
      order by updated_at desc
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

revoke all on function public.calculator_channel_key(text) from public, anon, authenticated;
grant execute on function public.calculator_channel_key(text) to service_role;

revoke all on function public.calculator_history(jsonb) from public, anon, authenticated;
grant execute on function public.calculator_history(jsonb) to service_role;

revoke all on function public.calculator_scenarios(jsonb) from public, anon, authenticated;
grant execute on function public.calculator_scenarios(jsonb) to service_role;
