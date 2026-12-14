-- AJ-43: background queue for "Sync ke Accurate". Additive only.
-- Adds public.sync_jobs (one row per click on Sync) and public.sync_job_items (one row per order in a job),
-- plus four functions the server worker calls with the service role key. Each order is still written to
-- sync_states / sync_batch_items / sync_log right after its own Accurate call (one sync_batches row per job).
-- No change to existing tables or rows. Does not touch public.batches, public.sales_lines, or any order row.
-- No secret is stored here; the worker endpoint is protected by CRON_SECRET in the app.
--
-- Apply by hand in the Supabase SQL Editor (project uqzzmrugbuxeivawqfld). Until it is applied, the Sync button
-- says this file must be run first and sends nothing to Accurate.

create table if not exists public.sync_jobs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by text not null,
  status text not null default 'queued',
  confirm_void boolean not null default false,
  total integer not null default 0,
  done_count integer not null default 0,
  success_count integer not null default 0,
  fail_count integer not null default 0,
  skipped_count integer not null default 0,
  batch_id uuid references public.sync_batches(id) on delete set null,
  lease_token text,
  lease_until timestamptz,
  invocations integer not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  error text,
  constraint sync_jobs_status_check check (status in ('queued', 'running', 'done', 'failed'))
);

create index if not exists sync_jobs_open_idx on public.sync_jobs (created_at, id) where status in ('queued', 'running');
create index if not exists sync_jobs_created_idx on public.sync_jobs (created_at desc);

create table if not exists public.sync_job_items (
  job_id uuid not null references public.sync_jobs(id) on delete cascade,
  no_pesanan text not null,
  position integer not null,
  planned_action text,
  status text not null default 'queued',
  attempts integer not null default 0,
  action text,
  accurate_id text,
  accurate_number text,
  error text,
  note text,
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (job_id, no_pesanan),
  constraint sync_job_items_status_check check (status in ('queued', 'running', 'berhasil', 'gagal', 'dilewati')),
  constraint sync_job_items_action_check check (action is null or action in ('create', 'update', 'delete'))
);

-- An order can be waiting or running in only one job at a time (double click, two tabs, two users).
create unique index if not exists sync_job_items_one_open on public.sync_job_items (no_pesanan) where status in ('queued', 'running');
create index if not exists sync_job_items_job_idx on public.sync_job_items (job_id, position);

comment on table public.sync_jobs is 'AJ-43: background Sync ke Accurate job. Lease (lease_token, lease_until) keeps one worker per job.';
comment on table public.sync_job_items is 'AJ-43: one order in a background sync job. status queued/running/berhasil/gagal/dilewati.';

alter table public.sync_jobs enable row level security;
alter table public.sync_job_items enable row level security;
drop policy if exists "admin sync jobs" on public.sync_jobs;
drop policy if exists "admin sync job items" on public.sync_job_items;
create policy "admin sync jobs" on public.sync_jobs for all to authenticated using (true) with check (true);
create policy "admin sync job items" on public.sync_job_items for all to authenticated using (true) with check (true);

-- Recount the job's progress from its items.
create or replace function public.sync_job_recount(p_job_id uuid)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.sync_jobs j
  set done_count = c.done,
      success_count = c.ok,
      fail_count = c.bad,
      skipped_count = c.skipped,
      updated_at = now()
  from (
    select count(*) filter (where status in ('berhasil', 'gagal', 'dilewati')) as done,
           count(*) filter (where status = 'berhasil') as ok,
           count(*) filter (where status = 'gagal') as bad,
           count(*) filter (where status = 'dilewati') as skipped
    from public.sync_job_items
    where job_id = p_job_id
  ) c
  where j.id = p_job_id;
$$;

-- Enqueue. p_items is a JSON array of {"no": "...", "action": "..."} in display order.
-- Orders already queued or running in another job are left out. Returns {"job_id": uuid|null, "accepted": [no...]}.
create or replace function public.enqueue_sync_job(p_created_by text, p_items jsonb, p_confirm_void boolean)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_job uuid := gen_random_uuid();
  v_accepted text[];
begin
  if coalesce(btrim(p_created_by), '') = '' then
    raise exception 'created_by required';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'items must be a json array';
  end if;
  if not exists (
    select 1
    from jsonb_array_elements(p_items) e
    where coalesce(e->>'no', '') <> ''
      and not exists (
        select 1 from public.sync_job_items i
        where i.no_pesanan = e->>'no' and i.status in ('queued', 'running')
      )
  ) then
    return jsonb_build_object('job_id', null, 'accepted', '[]'::jsonb);
  end if;
  insert into public.sync_jobs (id, created_by, confirm_void, status)
  values (v_job, p_created_by, coalesce(p_confirm_void, false), 'queued');
  with src as (
    select distinct on (e->>'no') e->>'no' as no, nullif(e->>'action', '') as action, t.ord::integer as position
    from jsonb_array_elements(p_items) with ordinality as t(e, ord)
    where coalesce(e->>'no', '') <> ''
    order by e->>'no', t.ord
  ), ins as (
    insert into public.sync_job_items (job_id, no_pesanan, position, planned_action)
    select v_job, src.no, src.position, src.action from src
    on conflict (no_pesanan) where status in ('queued', 'running') do nothing
    returning no_pesanan, position
  )
  select coalesce(array_agg(no_pesanan order by position), '{}') into v_accepted from ins;
  if cardinality(v_accepted) = 0 then
    -- Lost a race with another click: nothing to do, the job closes at once.
    update public.sync_jobs
    set status = 'done', finished_at = now(), updated_at = now(), error = 'Semua pesanan sudah ada di job lain.'
    where id = v_job;
    return jsonb_build_object('job_id', null, 'accepted', '[]'::jsonb);
  end if;
  update public.sync_jobs set total = cardinality(v_accepted), updated_at = now() where id = v_job;
  return jsonb_build_object('job_id', v_job, 'accepted', to_jsonb(v_accepted));
end;
$$;

-- Claim the oldest open job whose lease is free. Two workers never get the same job (skip locked + lease).
-- Items left 'running' by a killed invocation go back to 'queued', or to 'gagal' after p_max_attempts starts.
create or replace function public.claim_sync_job(p_token text, p_lease_seconds integer, p_max_attempts integer)
returns setof public.sync_jobs
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_lease_seconds < 1 or p_lease_seconds > 600 then
    raise exception 'lease seconds out of range';
  end if;
  if coalesce(btrim(p_token), '') = '' then
    raise exception 'token required';
  end if;
  select id into v_id
  from public.sync_jobs
  where status in ('queued', 'running')
    and (lease_until is null or lease_until < now())
  order by created_at, id
  limit 1
  for update skip locked;
  if v_id is null then
    return;
  end if;
  update public.sync_jobs
  set status = 'running',
      lease_token = p_token,
      lease_until = now() + make_interval(secs => p_lease_seconds),
      started_at = coalesce(started_at, now()),
      invocations = invocations + 1,
      updated_at = now()
  where id = v_id;
  update public.sync_job_items
  set status = case when attempts >= greatest(p_max_attempts, 1) then 'gagal' else 'queued' end,
      error = case when attempts >= greatest(p_max_attempts, 1)
        then 'Proses terhenti ' || attempts || ' kali di pesanan ini. Cek faktur di Accurate, lalu sync ulang (faktur yang sudah ada diperbarui, tidak dibuat ganda).'
        else error end,
      finished_at = case when attempts >= greatest(p_max_attempts, 1) then now() else null end,
      updated_at = now()
  where job_id = v_id and status = 'running';
  perform public.sync_job_recount(v_id);
  return query select * from public.sync_jobs where id = v_id;
end;
$$;

-- Extend the lease. False when another worker holds the job now.
create or replace function public.renew_sync_job(p_job_id uuid, p_token text, p_lease_seconds integer)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_lease_seconds < 1 or p_lease_seconds > 600 then
    raise exception 'lease seconds out of range';
  end if;
  update public.sync_jobs
  set lease_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = p_job_id and status = 'running' and lease_token = p_token;
  return found;
end;
$$;

-- One order's progress, only by the worker that holds the lease. 'running' counts an attempt.
create or replace function public.mark_sync_job_item(
  p_job_id uuid, p_token text, p_no text, p_status text,
  p_action text, p_accurate_id text, p_accurate_number text, p_error text, p_note text
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform 1 from public.sync_jobs
  where id = p_job_id and status = 'running' and lease_token = p_token
  for update;
  if not found then
    return false;
  end if;
  update public.sync_job_items
  set status = p_status,
      attempts = attempts + case when p_status = 'running' then 1 else 0 end,
      action = coalesce(p_action, action),
      accurate_id = coalesce(p_accurate_id, accurate_id),
      accurate_number = coalesce(p_accurate_number, accurate_number),
      error = case when p_status = 'running' then error else p_error end,
      note = case when p_status = 'running' then note else p_note end,
      started_at = case when p_status = 'running' then now() else started_at end,
      finished_at = case when p_status in ('berhasil', 'gagal', 'dilewati') then now() else null end,
      updated_at = now()
  where job_id = p_job_id and no_pesanan = p_no;
  if not found then
    return false;
  end if;
  perform public.sync_job_recount(p_job_id);
  return true;
end;
$$;

revoke all on function public.sync_job_recount(uuid) from public, anon, authenticated;
revoke all on function public.enqueue_sync_job(text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.claim_sync_job(text, integer, integer) from public, anon, authenticated;
revoke all on function public.renew_sync_job(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.mark_sync_job_item(uuid, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.sync_job_recount(uuid) to service_role;
grant execute on function public.enqueue_sync_job(text, jsonb, boolean) to service_role;
grant execute on function public.claim_sync_job(text, integer, integer) to service_role;
grant execute on function public.renew_sync_job(uuid, text, integer) to service_role;
grant execute on function public.mark_sync_job_item(uuid, text, text, text, text, text, text, text, text) to service_role;

notify pgrst, 'reload schema';
