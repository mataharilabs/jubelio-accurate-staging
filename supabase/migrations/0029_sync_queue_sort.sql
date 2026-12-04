-- Sortable Accurate sync queue. Additive only: replaces public.sync_queue(jsonb).
-- Does not change tables, does not touch public.batches or public.sales_lines,
-- and does not update order or sync rows.
-- Sort values match src/lib/domain/sync-sort.ts. Unknown sort keeps Tgl Pesanan
-- descending, then no_pesanan. Apply by hand in the SQL Editor before merging.
--
--   1. Open Supabase → SQL Editor.
--   2. Paste this file and run it.
--   3. Confirm: select proname from pg_proc where proname = 'sync_queue';

create or replace function public.sync_queue(p jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with bounds as (
    select
      greatest(coalesce((p->>'page')::integer, 0), 0) as page_no,
      least(greatest(coalesce((p->>'pageSize')::integer, 25), 1), 200) as size,
      lower(coalesce(p->>'q', '')) as q,
      nullif(p->>'from', '')::date as dfrom,
      nullif(p->>'to', '')::date as dto,
      coalesce(p->>'store', '') as store_name,
      coalesce(p->>'channel', '') as channel,
      coalesce(p->>'reason', '') as reason,
      coalesce(p->>'action', '') as action,
      nullif(p->>'ppnReportDate', '')::date as ppn,
      sort.sort_key,
      sort.sort_desc
    from (
      select case
        when btrim(coalesce(p->>'sort', '')) in (
          'noPesanan', '-noPesanan',
          'day', '-day',
          'store', '-store',
          'channel', '-channel',
          'status', '-status',
          'revenue', '-revenue',
          'reason', '-reason',
          'closed', '-closed',
          'action', '-action',
          'updatedAt', '-updatedAt',
          'syncedAt', '-syncedAt'
        ) then btrim(p->>'sort')
        else ''
      end as raw
    ) chosen
    cross join lateral (
      select
        case when chosen.raw = '' then 'day' else regexp_replace(chosen.raw, '^-', '') end as sort_key,
        case when chosen.raw = '' then true else left(chosen.raw, 1) = '-' end as sort_desc
    ) sort
  ),
  -- Materialize once: count, store/channel facets, and the page share this set.
  -- Reason and action expressions sit in CASE branches so the default page does not
  -- read order_lines, sync_batch_items, or order_syncs.
  scoped as materialized (
    select
      v.id,
      v.no_pesanan,
      v.version_no,
      v.import_id,
      v.source,
      v.created_at,
      v.created_by,
      v.is_current,
      v.tanggal,
      v.order_day,
      v.channel,
      v.store_name,
      v.customer_name,
      v.customer_code,
      v.province,
      v.city,
      v.kurir,
      v.status,
      v.lokasi_gudang,
      v.total_nilai_pesanan,
      v.total_diskon,
      v.qty,
      v.revenue,
      v.data_status,
      v.content_updated_at,
      v.return_case,
      v.parent_no_pesanan,
      v.loss_sibling,
      st.last_synced_version_id,
      st.accurate_id,
      st.accurate_number,
      st.last_sync_status,
      st.decision,
      st.decision_version_id,
      st.updated_at,
      st.synced_at,
      (st.no_pesanan is not null) as has_sync_state
    from public.order_versions v
    left join public.sync_states st on st.no_pesanan = v.no_pesanan
    cross join bounds b
    where v.is_current
      and v.data_status is distinct from 'deleted'
      and (
        st.synced_at is null
        or (v.content_updated_at is not null and v.content_updated_at > st.synced_at)
      )
      and not (v.source = 'manual_delete' and st.last_synced_version_id is null)
      and (b.dfrom is null or coalesce(v.order_day, (v.tanggal at time zone 'UTC')::date) >= b.dfrom)
      and (b.dto is null or coalesce(v.order_day, (v.tanggal at time zone 'UTC')::date) <= b.dto)
      and (
        coalesce(jsonb_array_length(p->'days'), 0) = 0
        or to_char(coalesce(v.order_day, (v.tanggal at time zone 'UTC')::date), 'YYYY-MM-DD') in (select jsonb_array_elements_text(p->'days'))
      )
      and (
        b.q = ''
        or strpos(lower(concat_ws(' ', v.no_pesanan, v.customer_name, v.store_name)), b.q) > 0
      )
      and case
        when b.reason = '' then true
        else public.sync_review_reason(
          case
            when v.source = 'manual_delete' and (
              st.last_synced_version_id is null
              or not exists (select 1 from public.order_versions synced where synced.id = st.last_synced_version_id)
            ) then null
            when v.source = 'manual_delete' then 'Batal'
            when v.source = 'cancel' or upper(coalesce(v.status, '')) in ('CANCELED', 'CANCELLED', 'CANCEL') then 'Batal'
            when st.last_synced_version_id is null
              or not exists (select 1 from public.order_versions synced where synced.id = st.last_synced_version_id)
              then 'Baru'
            else public.sync_order_category(v.id, st.last_synced_version_id)
          end,
          (
            st.last_synced_version_id is not null
            and exists (select 1 from public.order_versions synced where synced.id = st.last_synced_version_id)
          ) or nullif(coalesce(st.accurate_number, ''), '') is not null,
          public.sync_failure_error(v.id, v.no_pesanan, v.created_at) is not null
        ) = b.reason
      end
      and case
        when b.action = '' then true
        else public.sync_accurate_action(
          v.status,
          (
            st.last_synced_version_id is not null
            and exists (select 1 from public.order_versions synced where synced.id = st.last_synced_version_id)
          ) or nullif(coalesce(st.accurate_number, ''), '') is not null,
          coalesce(v.order_day, (v.tanggal at time zone 'UTC')::date),
          b.ppn,
          coalesce(v.loss_sibling, false)
        ) = b.action
      end
  ),
  filtered as (
    select s.*
    from scoped s
    cross join bounds b
    where (b.store_name = '' or s.store_name = b.store_name)
      and (b.channel = '' or s.channel = b.channel)
  ),

  -- Sort keys are computed only in the CASE arm for p->>'sort'. Reason and action
  -- call sync_review_reason / sync_accurate_action, the same expressions as the
  -- filters above, and only when that column is the sort field. closed is
  -- order_day <= ppnReportDate. Default (empty or unknown sort) stays
  -- order_day desc, no_pesanan. Helper columns are removed from the JSON rows.
  keyed as (
    select
      f.*,
      b.sort_desc,
      case b.sort_key
        when 'noPesanan' then nullif(btrim(f.no_pesanan), '')
        when 'store' then nullif(btrim(f.store_name), '')
        when 'channel' then nullif(btrim(f.channel), '')
        when 'status' then nullif(btrim(f.status), '')
        when 'reason' then nullif(btrim(public.sync_review_reason(
          case
            when f.source = 'manual_delete' and (
              f.last_synced_version_id is null
              or not exists (select 1 from public.order_versions synced where synced.id = f.last_synced_version_id)
            ) then null
            when f.source = 'manual_delete' then 'Batal'
            when f.source = 'cancel' or upper(coalesce(f.status, '')) in ('CANCELED', 'CANCELLED', 'CANCEL') then 'Batal'
            when f.last_synced_version_id is null
              or not exists (select 1 from public.order_versions synced where synced.id = f.last_synced_version_id)
              then 'Baru'
            else public.sync_order_category(f.id, f.last_synced_version_id)
          end,
          (
            f.last_synced_version_id is not null
            and exists (select 1 from public.order_versions synced where synced.id = f.last_synced_version_id)
          ) or nullif(coalesce(f.accurate_number, ''), '') is not null,
          public.sync_failure_error(f.id, f.no_pesanan, f.created_at) is not null
        )), '')
        when 'action' then nullif(btrim(public.sync_accurate_action(
          f.status,
          (
            f.last_synced_version_id is not null
            and exists (select 1 from public.order_versions synced where synced.id = f.last_synced_version_id)
          ) or nullif(coalesce(f.accurate_number, ''), '') is not null,
          coalesce(f.order_day, (f.tanggal at time zone 'UTC')::date),
          b.ppn,
          coalesce(f.loss_sibling, false)
        )), '')
        else null
      end as sort_text,
      case when b.sort_key = 'day'
        then coalesce(f.order_day, (f.tanggal at time zone 'UTC')::date)
      end as sort_day,
      case when b.sort_key = 'revenue' then f.revenue end as sort_revenue,
      case b.sort_key
        when 'updatedAt' then f.content_updated_at
        when 'syncedAt' then f.synced_at
        else null
      end as sort_time,
      case when b.sort_key = 'closed' then
        b.ppn is not null
        and coalesce(f.order_day, (f.tanggal at time zone 'UTC')::date) is not null
        and coalesce(f.order_day, (f.tanggal at time zone 'UTC')::date) <= b.ppn
      end as sort_closed
    from filtered f
    cross join bounds b
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'page', (select page_no from bounds),
    'pageSize', (select size from bounds),
    'facets', jsonb_build_object(
      'stores', coalesce((
        select jsonb_agg(x order by x)
        from (select distinct store_name as x from scoped where store_name <> '') s
      ), '[]'::jsonb),
      'channels', coalesce((
        select jsonb_agg(x order by x)
        from (select distinct channel as x from scoped where channel <> '') s
      ), '[]'::jsonb)
    ),
    'rows', coalesce((
      select jsonb_agg(
        to_jsonb(t) - 'sort_text' - 'sort_day' - 'sort_revenue' - 'sort_time' - 'sort_closed' - 'sort_desc'
        order by
          case when not t.sort_desc then t.sort_text end asc nulls last,
          case when t.sort_desc then t.sort_text end desc nulls last,
          case when not t.sort_desc then t.sort_day end asc nulls last,
          case when t.sort_desc then t.sort_day end desc nulls last,
          case when not t.sort_desc then t.sort_revenue end asc nulls last,
          case when t.sort_desc then t.sort_revenue end desc nulls last,
          case when not t.sort_desc then t.sort_time end asc nulls last,
          case when t.sort_desc then t.sort_time end desc nulls last,
          case when not t.sort_desc then t.sort_closed end asc nulls last,
          case when t.sort_desc then t.sort_closed end desc nulls last,
          t.no_pesanan asc nulls last
      )
      from (
        select *
        from keyed
        order by
          case when not sort_desc then sort_text end asc nulls last,
          case when sort_desc then sort_text end desc nulls last,
          case when not sort_desc then sort_day end asc nulls last,
          case when sort_desc then sort_day end desc nulls last,
          case when not sort_desc then sort_revenue end asc nulls last,
          case when sort_desc then sort_revenue end desc nulls last,
          case when not sort_desc then sort_time end asc nulls last,
          case when sort_desc then sort_time end desc nulls last,
          case when not sort_desc then sort_closed end asc nulls last,
          case when sort_desc then sort_closed end desc nulls last,
          no_pesanan asc nulls last
        offset (select page_no::bigint from bounds) * (select size::bigint from bounds)
        limit (select size from bounds)
      ) t
    ), '[]'::jsonb)
  );
$$;


revoke all on function public.sync_queue(jsonb) from public, anon, authenticated;
grant execute on function public.sync_queue(jsonb) to service_role;
