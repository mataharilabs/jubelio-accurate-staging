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

-- Last HPP is one lookup (effective_product_cost), not per line.
-- Coverage for the previous 6 months counts this SKU's orders against fee rows
-- by order id. Fee amounts are allocated only for the newest covered month
-- of each channel, so a heavy SKU does not spread fees across every month.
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
  v_from date := (date_trunc('month', v_today)::date - interval '1 month')::date;
  v_to date := (date_trunc('month', v_today)::date - interval '1 day')::date;
  v_fee_from date := (date_trunc('month', v_today)::date - interval '6 months')::date;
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
  v_spend numeric;
  v_fee_months jsonb := '[]'::jsonb;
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
      'windowFallback', false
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

  if not exists (select 1 from pg_temp.calc_hist_orders where month = v_from) then
    select max(month) into v_from from pg_temp.calc_hist_orders;
    if v_from is null then
      select date_trunc('month', max(v.order_day))::date
        into v_from
      from public.order_lines l
      join public.order_versions v on v.id = l.version_id
      where l.sku = v_sku
        and v.is_current
        and v.source not in ('cancel', 'manual_delete')
        and coalesce(v.data_status, 'active') = 'active'
        and coalesce(v.status, '') not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL');
      if v_from is null then
        v_open := false;
        v_to := null;
      else
        v_to := (v_from + interval '1 month' - interval '1 day')::date;
        v_fallback := true;
      end if;
    else
      v_to := (v_from + interval '1 month' - interval '1 day')::date;
      v_fallback := v_from <> (v_month - interval '1 month')::date;
    end if;
  end if;

  if v_open then
    select
      coalesce(sum(qty), 0),
      coalesce(sum(revenue), 0),
      coalesce(sum(gross), 0),
      coalesce(sum(price_base), 0),
      count(*)
    into v_qty, v_net, v_gross, v_price_base, v_orders
    from pg_temp.calc_hist_orders
    where month = v_from;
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

  select case
    when not v_open then null
    when not exists (
      select 1 from public.marketing_spend m
      where m.deleted_at is null
        and m.period_end >= v_from
        and m.period_start <= v_to
        and lower(btrim(m.store_name)) in (
          select distinct lower(btrim(store_name))
          from pg_temp.calc_hist_orders
          where month = v_from and btrim(coalesce(store_name, '')) <> ''
        )
    ) then null
    else (
      with stores as (
        select distinct lower(btrim(store_name)) as store_key
        from pg_temp.calc_hist_orders
        where month = v_from and btrim(coalesce(store_name, '')) <> ''
      ),
      sku_store as (
        select lower(btrim(store_name)) as store_key, channel, sum(revenue) as sku_revenue
        from pg_temp.calc_hist_orders
        where month = v_from and channel <> ''
        group by 1, 2
      ),
      store_rev as (
        select lower(btrim(v.store_name)) as store_key,
          public.calculator_channel_key(v.channel) as channel,
          sum(coalesce(l.revenue_per_unit, 0) * l.qty) as revenue
        from public.order_versions v
        join public.order_lines l on l.version_id = v.id
        where v.is_current
          and v.order_day >= v_from
          and v.order_day <= v_to
          and v.source not in ('cancel', 'manual_delete')
          and coalesce(v.data_status, 'active') = 'active'
          and coalesce(v.status, '') not in ('RETURNED', 'CANCELED', 'CANCELLED', 'CANCEL')
          and lower(btrim(v.store_name)) in (select store_key from stores)
        group by 1, 2
      ),
      spend as (
        select lower(btrim(m.store_name)) as store_key,
          lower(btrim(m.platform)) as platform,
          sum(
            m.spend * (
              greatest(0, (least(m.period_end, v_to) - greatest(m.period_start, v_from) + 1))::numeric
              / greatest(1, (m.period_end - m.period_start + 1))::numeric
            )
          ) as spend
        from public.marketing_spend m
        where m.deleted_at is null
          and m.period_end >= v_from
          and m.period_start <= v_to
          and lower(btrim(m.store_name)) in (select store_key from stores)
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
        select s.store_key, r.channel,
          case
            when sum(r.revenue) over (partition by s.store_key, s.platform) = 0 then 0
            else s.spend * r.revenue / sum(r.revenue) over (partition by s.store_key, s.platform)
          end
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
      )
      select coalesce(sum(coalesce(ch.spend, 0) * ss.sku_revenue / sr.revenue) filter (where sr.revenue > 0), 0)
      from sku_store ss
      join store_rev sr on sr.store_key = ss.store_key and sr.channel = ss.channel
      left join mkt_channel ch on ch.store_key = ss.store_key and ch.channel = ss.channel
    )
  end
  into v_spend;

  if coalesce(v_name, '') = '' then
    select l.product_name
      into v_name
    from public.order_lines l
    join public.order_versions v on v.id = l.version_id
    where l.sku = v_sku
      and v.is_current
      and coalesce(l.product_name, '') <> ''
      and (v_from is null or v.order_day >= v_from)
      and (v_to is null or v.order_day <= v_to)
    group by l.product_name
    order by count(*) desc, l.product_name
    limit 1;
  end if;
  v_name := coalesce(v_name, '');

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
    'marketingSpend', case when v_spend is null then null else to_jsonb(round(v_spend, 2)) end,
    'marketingPriceBase', case
      when v_price_base > 0 then to_jsonb(round(v_price_base, 2))
      when v_gross > 0 then to_jsonb(round(v_gross, 2))
      else null
    end,
    'windowFrom', case when v_open then to_jsonb(to_char(v_from, 'YYYY-MM-DD')) else null end,
    'windowTo', case when v_open then to_jsonb(to_char(v_to, 'YYYY-MM-DD')) else null end,
    'windowFallback', v_fallback,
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

revoke all on function public.calculator_channel_key(text) from public, anon, authenticated;
grant execute on function public.calculator_channel_key(text) to service_role;

revoke all on function public.calculator_history(jsonb) from public, anon, authenticated;
grant execute on function public.calculator_history(jsonb) to service_role;

revoke all on function public.calculator_scenarios(jsonb) from public, anon, authenticated;
grant execute on function public.calculator_scenarios(jsonb) to service_role;
