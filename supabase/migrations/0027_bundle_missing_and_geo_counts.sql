-- Additive: order counts for Mapping Provinsi, empty bundle rows, and
-- the date span of orders that use a paket.
-- Only indexes and functions. Does not drop columns or rows.
-- Does not redefine orders_page. Does not touch batches or sales_lines.
--
-- geo_order_counts groups current active orders. The partial index keeps that
-- group-by inside the API statement timeout (authenticator, 8s): the planner
-- can scan only current versions instead of every historical version.
-- bundle_missing_summary reads the small missing_weight slice.
-- bundle_affected_orders is a left-anchored prefix lookup on bundle_key.

create index if not exists order_versions_current_geo_idx
  on public.order_versions (province, city)
  where is_current;

create index if not exists order_lines_missing_weight_idx
  on public.order_lines (bundle_key)
  where missing_weight;

create index if not exists order_lines_bundle_key_idx
  on public.order_lines (bundle_key)
  where bundle_key is not null;

create or replace function public.geo_order_counts()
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
  group by v.province, v.city;
$$;

-- Literal suffix match of bundle_key like '%-' || sku. % and _ inside the SKU
-- are escaped so they stay literal.
create or replace function public.bundle_missing_summary()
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

-- Orders whose current lines use one of the paket: bundle_key like sku || '-%'.
create or replace function public.bundle_affected_orders(p_bundles text[])
returns table (orders integer, first_day date, last_day date)
language sql
stable
security invoker
set search_path = public
as $$
  select
    count(distinct v.id)::integer as orders,
    min(v.order_day) as first_day,
    max(v.order_day) as last_day
  from public.order_lines l
  join public.order_versions v
    on v.id = l.version_id
   and v.is_current
  where l.bundle_key is not null
    and exists (
      select 1
      from unnest(coalesce(p_bundles, '{}'::text[])) as raw(sku)
      where btrim(coalesce(raw.sku, '')) <> ''
        and l.bundle_key like replace(replace(replace(btrim(raw.sku), '\', '\\'), '%', '\%'), '_', '\_') || '-%' escape '\'
    );
$$;

grant execute on function public.geo_order_counts() to authenticated;
grant execute on function public.bundle_missing_summary() to authenticated;
grant execute on function public.bundle_affected_orders(text[]) to authenticated;
