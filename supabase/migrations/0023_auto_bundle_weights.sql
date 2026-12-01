-- Additive: auto-created bundle component weights for paket that have no rows yet.
-- Does not drop columns or rows. Does not touch public.batches or public.sales_lines.
-- Does not redefine orders_page or any other existing function.
--
-- The app computes weight_pct before calling ensure_auto_bundle_components:
--   1. If every component has a positive catalog price, the split is price × qty.
--   2. Otherwise the split is equal. Qty is stored but is not the weight basis.
--   3. Percentages use 4 decimals. The last component absorbs the remainder so the total is 100.
-- Rows are inserted only when bundle_components has no row for that bundle_sku.
-- An existing paket, including one an admin already edited, is left unchanged.
-- confirmed_at stays null and needs_review stays true until save_bundle_components
-- replaces the rows (admin save / Excel import). That function does not list the
-- new columns, so its insert keeps the defaults: weight_source manual, needs_review false.
-- This function does not rewrite order_lines. A later Jubelio pull reapplies the split.

alter table public.bundle_components
  add column if not exists weight_source text not null default 'manual';

alter table public.bundle_components
  drop constraint if exists bundle_components_weight_source_check;
alter table public.bundle_components
  add constraint bundle_components_weight_source_check
  check (weight_source in ('manual', 'auto', 'import'));

alter table public.bundle_components
  add column if not exists needs_review boolean not null default false;

alter table public.bundle_components
  add column if not exists weight_basis text;

alter table public.bundle_components
  drop constraint if exists bundle_components_weight_basis_check;
alter table public.bundle_components
  add constraint bundle_components_weight_basis_check
  check (weight_basis is null or weight_basis in ('price', 'equal'));

comment on column public.bundle_components.weight_source is
  'manual = admin save or Excel import. auto = created from the Jubelio component list. Existing rows stay manual.';

comment on column public.bundle_components.needs_review is
  'True for auto-created rows until an admin saves the paket. Shown as Perlu dicek.';

comment on column public.bundle_components.weight_basis is
  'price = price × qty. equal = even split because a catalog price was missing. Null on admin-saved rows.';

create index if not exists bundle_components_needs_review_idx
  on public.bundle_components (bundle_sku)
  where needs_review;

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
        -- Another writer already stored this paket, or one value is not insertable.
        -- Leave every existing row untouched.
        null;
    end;
  end loop;
  return jsonb_build_object('created', to_jsonb(created));
end;
$$;

grant execute on function public.ensure_auto_bundle_components(jsonb) to authenticated;
