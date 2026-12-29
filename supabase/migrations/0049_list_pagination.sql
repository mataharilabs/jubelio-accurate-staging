-- Additive helpers for server-side list pagination.
-- Does not drop columns or rows. Does not redefine orders_page, products_page,
-- settlements_page, settlement_summary, fee_report, or settlement_options.
-- Does not write to batches or sales_lines.

create index if not exists order_versions_current_day_idx
  on public.order_versions (order_day)
  where is_current;

create index if not exists products_active_sku_idx
  on public.products (sku)
  where active is distinct from false;

create index if not exists audit_log_at_id_idx
  on public.audit_log (at desc, id desc);

create index if not exists marketing_spend_period_idx
  on public.marketing_spend (period_start, period_end)
  where deleted_at is null;

-- Period-bounded geo counts. Null dates keep the previous all-history behaviour.
create or replace function public.geo_order_counts_period(p_from date default null, p_to date default null)
returns table (province text, city text, orders integer)
language sql
stable
security invoker
set search_path = public
as $$
  select
    v.province,
    v.city,
    count(*)::integer as orders
  from public.order_versions v
  where v.is_current
    and v.data_status = 'active'
    and (p_from is null or v.order_day >= p_from)
    and (p_to is null or v.order_day <= p_to)
  group by v.province, v.city;
$$;

-- Period-bounded missing-bundle summary. Null dates keep all history.
create or replace function public.bundle_missing_summary_period(p_from date default null, p_to date default null)
returns table (
  bundle_sku text,
  component_skus text[],
  orders integer,
  first_day date,
  last_day date
)
language sql
stable
security invoker
set search_path = public
as $$
  with matched as (
    select
      left(l.bundle_key, length(l.bundle_key) - length(btrim(l.sku)) - 1) as bundle_sku,
      btrim(l.sku) as component_sku,
      v.id as version_id,
      v.order_day as order_day
    from public.order_lines l
    join public.order_versions v
      on v.id = l.version_id
     and v.is_current
    where l.missing_weight
      and l.bundle_key is not null
      and btrim(coalesce(l.sku, '')) <> ''
      and l.bundle_key like '%-' || replace(replace(replace(btrim(l.sku), '\', '\\'), '%', '\%'), '_', '\_') escape '\'
      and length(l.bundle_key) > length(btrim(l.sku)) + 1
      and (p_from is null or v.order_day >= p_from)
      and (p_to is null or v.order_day <= p_to)
  )
  select
    m.bundle_sku,
    array_agg(distinct m.component_sku) as component_skus,
    count(distinct m.version_id)::integer as orders,
    min(m.order_day) as first_day,
    max(m.order_day) as last_day
  from matched m
  where m.bundle_sku <> ''
    and not exists (
      select 1 from public.bundle_components c where c.bundle_sku = m.bundle_sku
    )
  group by m.bundle_sku;
$$;

-- Catalog master page with product counts computed in the database.
create or replace function public.catalog_page(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  kind text := coalesce(p->>'kind', 'categories');
  q text := lower(btrim(coalesce(p->>'q', '')));
  status text := coalesce(p->>'status', 'active');
  page_no integer := greatest(0, coalesce((p->>'page')::integer, 0));
  page_size integer := least(200, greatest(1, coalesce((p->>'pageSize')::integer, 25)));
  total integer;
  rows jsonb;
begin
  if kind not in ('categories', 'brands') then
    raise exception 'Master tidak dikenal.';
  end if;

  if kind = 'categories' then
    select count(*) into total
    from public.categories c
    where (status = 'all' or (status = 'deleted' and c.active is false) or (status = 'active' and c.active is distinct from false))
      and (q = '' or lower(c.name) like '%' || q || '%');

    select coalesce(jsonb_agg(item order by item->>'name'), '[]'::jsonb) into rows
    from (
      select jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'active', c.active is distinct from false,
        'note', coalesce(c.note, ''),
        'updatedAt', c.updated_at,
        'updatedBy', c.updated_by,
        'productCount', coalesce(u.all_count, 0),
        'activeProductCount', coalesce(u.active_count, 0)
      ) as item
      from public.categories c
      left join (
        select category_id as id,
          count(*)::integer as all_count,
          count(*) filter (where active is distinct from false)::integer as active_count
        from public.products
        where category_id is not null
        group by category_id
      ) u on u.id = c.id
      where (status = 'all' or (status = 'deleted' and c.active is false) or (status = 'active' and c.active is distinct from false))
        and (q = '' or lower(c.name) like '%' || q || '%')
      order by c.name, c.id
      offset page_no * page_size
      limit page_size
    ) s;
  else
    select count(*) into total
    from public.brands b
    where (status = 'all' or (status = 'deleted' and b.active is false) or (status = 'active' and b.active is distinct from false))
      and (q = '' or lower(b.name) like '%' || q || '%');

    select coalesce(jsonb_agg(item order by item->>'name'), '[]'::jsonb) into rows
    from (
      select jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'active', b.active is distinct from false,
        'code', coalesce(b.code, ''),
        'note', coalesce(b.note, ''),
        'updatedAt', b.updated_at,
        'updatedBy', b.updated_by,
        'productCount', coalesce(u.all_count, 0),
        'activeProductCount', coalesce(u.active_count, 0)
      ) as item
      from public.brands b
      left join (
        select brand_id as id,
          count(*)::integer as all_count,
          count(*) filter (where active is distinct from false)::integer as active_count
        from public.products
        where brand_id is not null
        group by brand_id
      ) u on u.id = b.id
      where (status = 'all' or (status = 'deleted' and b.active is false) or (status = 'active' and b.active is distinct from false))
        and (q = '' or lower(b.name) like '%' || q || '%')
      order by b.name, b.id
      offset page_no * page_size
      limit page_size
    ) s;
  end if;

  return jsonb_build_object(
    'contract', '0049',
    'total', coalesce(total, 0),
    'page', page_no,
    'pageSize', page_size,
    'rows', coalesce(rows, '[]'::jsonb)
  );
end;
$$;

-- Cheap badge counts. Avoids loading maps, products, and the full sync queue.
create or replace function public.pending_badge_counts()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'channel', (
      select count(*)::integer from public.channel_store_map
      where mapped_at is null or needs_review is true or coalesce(channel, '') = '' or coalesce(store_name, '') = ''
    ),
    'geo', (
      (select count(*)::integer from public.province_map where mapped_at is null or needs_review is true or coalesce(official, '') = '')
      + (select count(*)::integer from public.city_map where mapped_at is null or needs_review is true or coalesce(official, '') = '')
    ),
    'hpp', (
      select count(*)::integer
      from public.products p
      where p.active is distinct from false
        and not exists (
          select 1 from public.product_costs c
          where c.sku = p.sku
            and c.unit_cost is not null
            and (c.source = 'manual' or c.unit_cost > 0)
        )
    ),
    'bundleAuto', (
      select count(distinct bundle_sku)::integer from public.bundle_components where needs_review is true
    ),
    'bundlePending', (
      select count(*)::integer from public.bundle_weights where confirmed_at is null
    )
  );
$$;

-- HPP master page. Carry-forward matches costForMonth: latest usable cost on or before the month.
create or replace function public.hpp_page(p jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  q text := lower(btrim(coalesce(p->>'q', '')));
  confirmed text := coalesce(p->>'confirmed', '');
  month_start date := coalesce((p->>'month')::date, date_trunc('month', (now() at time zone 'Asia/Jakarta'))::date);
  page_no integer := greatest(0, coalesce((p->>'page')::integer, 0));
  page_size integer := least(200, greatest(1, coalesce((p->>'pageSize')::integer, 25)));
  total integer;
  pending integer;
  rows jsonb;
begin
  with chosen as (
    select distinct on (c.sku)
      c.sku, c.unit_cost, c.source, c.period_month, c.fetched_at
    from public.product_costs c
    where c.period_month <= month_start
      and c.unit_cost is not null
      and (c.source = 'manual' or c.unit_cost > 0)
    order by c.sku, c.period_month desc, case when c.source = 'manual' then 0 else 1 end, c.fetched_at desc
  ),
  base as (
    select
      p.sku, p.name, p.category_id, p.brand_id, p.active, p.accurate_found,
      ch.unit_cost, ch.source, ch.period_month, ch.fetched_at,
      (ch.period_month is not null and ch.period_month < month_start) as carried
    from public.products p
    left join chosen ch on ch.sku = p.sku
    where p.active is distinct from false
      and (q = '' or lower(p.sku) like '%' || q || '%' or lower(p.name) like '%' || q || '%')
  )
  select
    count(*) filter (where confirmed = '' or (confirmed = 'no' and unit_cost is null) or (confirmed = 'yes' and unit_cost is not null)),
    count(*) filter (where unit_cost is null)
  into total, pending
  from base;

  with chosen as (
    select distinct on (c.sku)
      c.sku, c.unit_cost, c.source, c.period_month, c.fetched_at
    from public.product_costs c
    where c.period_month <= month_start
      and c.unit_cost is not null
      and (c.source = 'manual' or c.unit_cost > 0)
    order by c.sku, c.period_month desc, case when c.source = 'manual' then 0 else 1 end, c.fetched_at desc
  ),
  base as (
    select
      p.sku, p.name, p.category_id, cat.name as category_name, p.brand_id, br.name as brand_name,
      p.active, p.accurate_found, ch.unit_cost, ch.source, ch.period_month, ch.fetched_at,
      (ch.period_month is not null and ch.period_month < month_start) as carried
    from public.products p
    left join chosen ch on ch.sku = p.sku
    left join public.categories cat on cat.id = p.category_id
    left join public.brands br on br.id = p.brand_id
    where p.active is distinct from false
      and (q = '' or lower(p.sku) like '%' || q || '%' or lower(p.name) like '%' || q || '%')
      and (confirmed = '' or (confirmed = 'no' and ch.unit_cost is null) or (confirmed = 'yes' and ch.unit_cost is not null))
  )
  select coalesce(jsonb_agg(item), '[]'::jsonb) into rows
  from (
    select jsonb_build_object(
      'sku', sku,
      'name', name,
      'categoryId', category_id,
      'categoryName', category_name,
      'brandId', brand_id,
      'brandName', brand_name,
      'active', active is distinct from false,
      'accurateFound', coalesce(accurate_found, 'unknown'),
      'hpp', unit_cost,
      'hppSource', source,
      'hppDate', period_month,
      'hppCarried', carried,
      'hppUpdatedAt', fetched_at
    ) as item
    from base
    order by sku
    offset page_no * page_size
    limit page_size
  ) s;

  return jsonb_build_object(
    'contract', '0049',
    'total', coalesce(total, 0),
    'pending', coalesce(pending, 0),
    'page', page_no,
    'pageSize', page_size,
    'month', month_start,
    'rows', coalesce(rows, '[]'::jsonb)
  );
end;
$$;

-- Filter options without the distinct SKU scan. SKU pickers search products instead.
create or replace function public.dashboard_options_lite()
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
    'skus', '[]'::jsonb,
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

grant execute on function public.geo_order_counts_period(date, date) to authenticated, service_role;
grant execute on function public.bundle_missing_summary_period(date, date) to authenticated, service_role;
grant execute on function public.catalog_page(jsonb) to authenticated, service_role;
grant execute on function public.pending_badge_counts() to authenticated, service_role;
grant execute on function public.dashboard_options_lite() to authenticated, service_role;
grant execute on function public.hpp_page(jsonb) to authenticated, service_role;
