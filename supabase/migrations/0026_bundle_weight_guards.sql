-- Additive: keep auto bobot from replacing a legacy bundle_weights definition,
-- and stop a manual save and an auto insert from interleaving on the same paket.
-- Replaces ensure_auto_bundle_components (0023) and save_bundle_components (0011).
-- Does not drop columns or rows. Does not touch batches or sales_lines.
-- Does not redefine orders_page.
--
-- Both functions take pg_advisory_xact_lock on 'bundle-components:' || bundle_sku
-- before they read or write that paket. ensure locks every SKU in sorted order
-- first so two multi-paket calls cannot deadlock.

create or replace function public.save_bundle_components(p jsonb)
returns void
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  bundle text := btrim(coalesce(p->>'bundleSku', ''));
  total numeric;
begin
  if bundle = '' then
    raise exception 'SKU paket wajib diisi.';
  end if;
  perform pg_advisory_xact_lock(hashtext('bundle-components:' || bundle));
  if jsonb_typeof(p->'components') is distinct from 'array' then
    raise exception 'Paket harus punya minimal satu komponen.';
  end if;
  if jsonb_array_length(p->'components') = 0 then
    raise exception 'Paket harus punya minimal satu komponen.';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p->'components') item
    where coalesce(btrim(item->>'sku'), '') = ''
       or coalesce(nullif(item->>'qty', '')::numeric, 0) <= 0
       or coalesce(nullif(item->>'weightPct', '')::numeric, -1) < 0
  ) then
    raise exception 'SKU, qty, dan bobot komponen tidak valid.';
  end if;
  if (
    select count(distinct btrim(item->>'sku'))
    from jsonb_array_elements(p->'components') item
  ) <> jsonb_array_length(p->'components') then
    raise exception 'SKU komponen dobel di paket yang sama.';
  end if;
  select coalesce(sum((item->>'weightPct')::numeric), 0)
    into total
  from jsonb_array_elements(p->'components') item;
  if abs(round(total, 4) - 100) > 0.0001 then
    raise exception 'Total bobot harus tepat 100%%.';
  end if;
  delete from public.bundle_components where bundle_sku = bundle;
  insert into public.bundle_components (
    bundle_sku, component_sku, qty, weight_pct, position, legacy_key, confirmed_at, updated_at
  )
  select
    bundle,
    btrim(item->>'sku'),
    (item->>'qty')::numeric,
    round((item->>'weightPct')::numeric, 4),
    (ordinality - 1)::integer,
    bundle || '-' || btrim(item->>'sku'),
    now(),
    now()
  from jsonb_array_elements(p->'components') with ordinality as t(item, ordinality);
end;
$$;

create or replace function public.ensure_auto_bundle_components(p jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  created text[] := '{}';
  item jsonb;
  bundle text;
  basis text;
begin
  if jsonb_typeof(p->'bundles') is distinct from 'array' then
    return jsonb_build_object('created', '[]'::jsonb);
  end if;
  for bundle in
    select sku
    from (
      select distinct btrim(coalesce(value->>'bundleSku', '')) as sku
      from jsonb_array_elements(p->'bundles') as element(value)
    ) names
    where sku <> ''
    order by sku
  loop
    perform pg_advisory_xact_lock(hashtext('bundle-components:' || bundle));
  end loop;
  for item in select value from jsonb_array_elements(p->'bundles')
  loop
    bundle := btrim(coalesce(item->>'bundleSku', ''));
    if bundle = '' or exists (select 1 from public.bundle_components where bundle_sku = bundle) then
      continue;
    end if;
    if jsonb_typeof(item->'components') is distinct from 'array' then
      continue;
    end if;
    if jsonb_array_length(item->'components') = 0 then
      continue;
    end if;
    if exists (
      select 1
      from public.bundle_weights w
      where w.bundle_key = bundle
         or exists (
           select 1
           from jsonb_array_elements(item->'components') component
           where w.bundle_key = bundle || '-' || btrim(component->>'sku')
         )
         or exists (
           select 1
           from public.products pr
           where coalesce(pr.sku, '') <> ''
             and w.bundle_key = bundle || '-' || pr.sku
         )
    ) then
      continue;
    end if;
    begin
      if exists (
        select 1
        from jsonb_array_elements(item->'components') component
        where coalesce(btrim(component->>'sku'), '') = ''
           or coalesce(nullif(component->>'qty', '')::numeric, 0) <= 0
           or coalesce(nullif(component->>'weightPct', '')::numeric, -1) < 0
           or coalesce(nullif(component->>'weightPct', '')::numeric, 101) > 100
      ) then
        null;
      elsif (
        select count(distinct btrim(component->>'sku'))
        from jsonb_array_elements(item->'components') component
      ) <> jsonb_array_length(item->'components') then
        null;
      elsif abs(round((
        select coalesce(sum((component->>'weightPct')::numeric), 0)
        from jsonb_array_elements(item->'components') component
      ), 4) - 100) > 0.0001 then
        null;
      else
        basis := case when item->>'basis' = 'price' then 'price' else 'equal' end;
        insert into public.bundle_components (
          bundle_sku, component_sku, qty, weight_pct, position, legacy_key,
          confirmed_at, updated_at, weight_source, needs_review, weight_basis
        )
        select
          bundle,
          btrim(component->>'sku'),
          (component->>'qty')::numeric,
          round((component->>'weightPct')::numeric, 4),
          (ordinality - 1)::integer,
          bundle || '-' || btrim(component->>'sku'),
          null,
          now(),
          'auto',
          true,
          basis
        from jsonb_array_elements(item->'components') with ordinality as t(component, ordinality);
        created := array_append(created, bundle);
      end if;
    exception
      when unique_violation or check_violation or data_exception or numeric_value_out_of_range then
        null;
    end;
  end loop;
  return jsonb_build_object('created', to_jsonb(created));
end;
$$;

grant execute on function public.save_bundle_components(jsonb) to authenticated;
grant execute on function public.ensure_auto_bundle_components(jsonb) to authenticated;
