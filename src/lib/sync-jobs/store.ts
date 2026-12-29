import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import { AppError } from "@/lib/errors";

/**
 * AJ-43: background queue for "Sync ke Accurate" (tables sync_jobs / sync_job_items, migration 0043).
 * Supabase in production; an in-memory twin with the same rules for local mode and tests.
 */

export type SyncJobStatus = "queued" | "running" | "done" | "failed";
export type SyncJobItemStatus = "queued" | "running" | "berhasil" | "gagal" | "dilewati";

export type SyncJob = {
  id: string;
  createdAt: string;
  createdBy: string;
  status: SyncJobStatus;
  confirmVoid: boolean;
  total: number;
  doneCount: number;
  successCount: number;
  failCount: number;
  skippedCount: number;
  batchId: string | null;
  leaseUntil: string | null;
  invocations: number;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  error: string | null;
};

export type SyncJobItem = {
  jobId: string;
  noPesanan: string;
  position: number;
  plannedAction: string | null;
  status: SyncJobItemStatus;
  attempts: number;
  action: "create" | "update" | "delete" | null;
  accurateId: string | null;
  accurateNumber: string | null;
  error: string | null;
  note: string | null;
  finishedAt: string | null;
};

export type ItemPatch = {
  status: SyncJobItemStatus;
  action?: SyncJobItem["action"];
  accurateId?: string | null;
  accurateNumber?: string | null;
  error?: string | null;
  note?: string | null;
};

export interface SyncJobStore {
  /** Leaves out orders already queued/running in another job. jobId is null when nothing was accepted. */
  enqueue(createdBy: string, items: { noPesanan: string; plannedAction: string | null }[], confirmVoid: boolean): Promise<{ jobId: string | null; accepted: string[] }>;
  /** Oldest open job with a free lease. Items left running by a killed invocation are re-queued (or failed after maxAttempts). */
  claim(token: string, leaseSeconds: number, maxAttempts: number): Promise<SyncJob | null>;
  renew(jobId: string, token: string, leaseSeconds: number): Promise<boolean>;
  queuedItems(jobId: string, limit: number): Promise<SyncJobItem[]>;
  markItem(jobId: string, token: string, noPesanan: string, patch: ItemPatch): Promise<boolean>;
  setBatch(jobId: string, token: string, batchId: string): Promise<boolean>;
  /** Drops the lease. status running = more work left for the next invocation. */
  release(jobId: string, token: string, status: SyncJobStatus, error?: string | null): Promise<boolean>;
  get(jobId: string): Promise<SyncJob | null>;
  recent(limit: number): Promise<{ jobs: SyncJob[]; items: SyncJobItem[] }>;
  /** Newest first. page is 0-based. Items belong only to the jobs on this page. */
  listPage(page: number, pageSize: number): Promise<{ jobs: SyncJob[]; items: SyncJobItem[]; total: number }>;
  listItems(jobId: string, page: number, pageSize: number): Promise<{ items: SyncJobItem[]; total: number; page: number; pageSize: number }>;
  /** Jobs with status queued or running. */
  openCount(): Promise<number>;
  /** Orders waiting or running in any job. The Sinkron page greys them out. */
  openNos(): Promise<string[]>;
  openNosAmong(nos: string[]): Promise<string[]>;
  /** An open job nobody holds (never started, or its worker died). */
  hasClaimable(): Promise<boolean>;
}

export const MIGRATION_0043 = "Jalankan supabase/migrations/0043_aj43_sync_jobs.sql di Supabase SQL Editor dulu. Tidak ada pesanan yang dikirim.";

type Row = Record<string, unknown>;

function str(value: unknown): string {
  return value == null ? "" : String(value);
}

function strOrNull(value: unknown): string | null {
  return value == null || value === "" ? null : String(value);
}

function int(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function jobFrom(row: Row): SyncJob {
  const status = str(row.status);
  return {
    id: str(row.id),
    createdAt: str(row.created_at),
    createdBy: str(row.created_by),
    status: status === "queued" || status === "done" || status === "failed" ? status : "running",
    confirmVoid: Boolean(row.confirm_void),
    total: int(row.total),
    doneCount: int(row.done_count),
    successCount: int(row.success_count),
    failCount: int(row.fail_count),
    skippedCount: int(row.skipped_count),
    batchId: strOrNull(row.batch_id),
    leaseUntil: strOrNull(row.lease_until),
    invocations: int(row.invocations),
    startedAt: strOrNull(row.started_at),
    finishedAt: strOrNull(row.finished_at),
    updatedAt: str(row.updated_at),
    error: strOrNull(row.error),
  };
}

const ITEM_STATUSES: SyncJobItemStatus[] = ["queued", "running", "berhasil", "gagal", "dilewati"];

function itemFrom(row: Row): SyncJobItem {
  const status = str(row.status) as SyncJobItemStatus;
  const action = str(row.action);
  return {
    jobId: str(row.job_id),
    noPesanan: str(row.no_pesanan),
    position: int(row.position),
    plannedAction: strOrNull(row.planned_action),
    status: ITEM_STATUSES.includes(status) ? status : "queued",
    attempts: int(row.attempts),
    action: action === "create" || action === "update" || action === "delete" ? action : null,
    accurateId: strOrNull(row.accurate_id),
    accurateNumber: strOrNull(row.accurate_number),
    error: strOrNull(row.error),
    note: strOrNull(row.note),
    finishedAt: strOrNull(row.finished_at),
  };
}

function explain(error: { message?: string; code?: string } | null, action: string): never {
  const text = error?.message ?? "";
  if (error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202" || /sync_jobs|sync_job_items|enqueue_sync_job|claim_sync_job|renew_sync_job|mark_sync_job_item|schema cache/i.test(text)) {
    throw new AppError(MIGRATION_0043);
  }
  throw new AppError(text || `Gagal ${action}.`);
}

class SupabaseSyncJobs implements SyncJobStore {
  constructor(private readonly sb: SupabaseClient) {}

  async enqueue(createdBy: string, items: { noPesanan: string; plannedAction: string | null }[], confirmVoid: boolean) {
    const { data, error } = await this.sb.rpc("enqueue_sync_job", {
      p_created_by: createdBy,
      p_items: items.map((item) => ({ no: item.noPesanan, action: item.plannedAction })),
      p_confirm_void: confirmVoid,
    });
    if (error) explain(error, "membuat job sync");
    const out = (data ?? {}) as { job_id?: string | null; accepted?: unknown };
    return { jobId: out.job_id ? String(out.job_id) : null, accepted: Array.isArray(out.accepted) ? out.accepted.map(String) : [] };
  }

  async claim(token: string, leaseSeconds: number, maxAttempts: number) {
    const { data, error } = await this.sb.rpc("claim_sync_job", { p_token: token, p_lease_seconds: leaseSeconds, p_max_attempts: maxAttempts });
    if (error) explain(error, "mengambil job sync");
    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Row[];
    return rows.length ? jobFrom(rows[0]) : null;
  }

  async renew(jobId: string, token: string, leaseSeconds: number) {
    const { data, error } = await this.sb.rpc("renew_sync_job", { p_job_id: jobId, p_token: token, p_lease_seconds: leaseSeconds });
    if (error) explain(error, "memperpanjang job sync");
    return data === true;
  }

  async queuedItems(jobId: string, limit: number) {
    const { data, error } = await this.sb.from("sync_job_items").select("*").eq("job_id", jobId).eq("status", "queued").order("position").limit(limit);
    if (error) explain(error, "membaca pesanan job sync");
    return ((data ?? []) as Row[]).map(itemFrom);
  }

  async markItem(jobId: string, token: string, noPesanan: string, patch: ItemPatch) {
    const { data, error } = await this.sb.rpc("mark_sync_job_item", {
      p_job_id: jobId,
      p_token: token,
      p_no: noPesanan,
      p_status: patch.status,
      p_action: patch.action ?? null,
      p_accurate_id: patch.accurateId ?? null,
      p_accurate_number: patch.accurateNumber ?? null,
      p_error: patch.error ?? null,
      p_note: patch.note ?? null,
    });
    if (error) explain(error, "menyimpan pesanan job sync");
    return data === true;
  }

  async setBatch(jobId: string, token: string, batchId: string) {
    const { data, error } = await this.sb.from("sync_jobs").update({ batch_id: batchId, updated_at: new Date().toISOString() })
      .eq("id", jobId).eq("lease_token", token).eq("status", "running").select("id");
    if (error) explain(error, "menyimpan batch job sync");
    return Array.isArray(data) && data.length > 0;
  }

  async release(jobId: string, token: string, status: SyncJobStatus, error: string | null = null) {
    const now = new Date().toISOString();
    const patch: Row = { status, lease_token: null, lease_until: null, updated_at: now, error };
    if (status === "done" || status === "failed") patch.finished_at = now;
    const { data, error: failure } = await this.sb.from("sync_jobs").update(patch).eq("id", jobId).eq("lease_token", token).select("id");
    if (failure) explain(failure, "melepas job sync");
    return Array.isArray(data) && data.length > 0;
  }

  async get(jobId: string) {
    const { data, error } = await this.sb.from("sync_jobs").select("*").eq("id", jobId).maybeSingle();
    if (error) explain(error, "membaca job sync");
    return data ? jobFrom(data as Row) : null;
  }

  async recent(limit: number) {
    const { data, error } = await this.sb.from("sync_jobs").select("*").order("created_at", { ascending: false }).limit(limit);
    if (error) explain(error, "membaca job sync");
    const jobs = ((data ?? []) as Row[]).map(jobFrom);
    const items: SyncJobItem[] = [];
    for (const job of jobs) items.push(...(await this.listItems(job.id, 0, 25)).items);
    return { jobs, items };
  }

  async listPage(page: number, pageSize: number) {
    const safePage = Math.max(0, page);
    const safeSize = Math.max(1, pageSize);
    const from = safePage * safeSize;
    const { data, error, count } = await this.sb.from("sync_jobs").select("*", { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, from + safeSize - 1);
    if (error) explain(error, "membaca job sync");
    const jobs = ((data ?? []) as Row[]).map(jobFrom);
    const items: SyncJobItem[] = [];
    for (const job of jobs) items.push(...(await this.listItems(job.id, 0, 25)).items);
    return { jobs, items, total: count ?? jobs.length };
  }

  async listItems(jobId: string, page: number, pageSize: number) {
    const safePage = Math.max(0, page);
    const safeSize = Math.max(1, pageSize);
    const from = safePage * safeSize;
    const { data, error, count } = await this.sb.from("sync_job_items").select("*", { count: "exact" }).eq("job_id", jobId).order("position").order("no_pesanan").range(from, from + safeSize - 1);
    if (error) explain(error, "membaca pesanan job sync");
    return { items: ((data ?? []) as Row[]).map(itemFrom), total: count ?? 0, page: safePage, pageSize: safeSize };
  }

  async openCount() {
    const { count, error } = await this.sb.from("sync_jobs").select("id", { count: "exact", head: true }).in("status", ["queued", "running"]);
    if (error) explain(error, "menghitung job sync aktif");
    return count ?? 0;
  }

  async openNos() {
    const { data, error } = await this.sb.from("sync_job_items").select("no_pesanan").in("status", ["queued", "running"]).limit(500);
    if (error) explain(error, "membaca antrean job sync");
    return ((data ?? []) as Row[]).map((row) => str(row.no_pesanan));
  }

  async openNosAmong(nos: string[]) {
    const unique = [...new Set(nos.filter(Boolean))];
    if (!unique.length) return [];
    const { data, error } = await this.sb.from("sync_job_items").select("no_pesanan").in("status", ["queued", "running"]).in("no_pesanan", unique);
    if (error) explain(error, "membaca antrean job sync");
    return ((data ?? []) as Row[]).map((row) => str(row.no_pesanan));
  }

  async hasClaimable() {
    const { data, error } = await this.sb.from("sync_jobs").select("id")
      .in("status", ["queued", "running"])
      .or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`)
      .limit(1);
    if (error) explain(error, "membaca job sync");
    return Array.isArray(data) && data.length > 0;
  }
}

type MemoryJob = SyncJob & { leaseToken: string | null };

/** Same rules as the SQL functions in 0043, for local mode and tests. now() is injectable. */
export class MemorySyncJobs implements SyncJobStore {
  jobs: MemoryJob[] = [];
  items: SyncJobItem[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private iso(offsetMs = 0) {
    return new Date(this.now() + offsetMs).toISOString();
  }

  private recount(job: MemoryJob) {
    const mine = this.items.filter((item) => item.jobId === job.id);
    job.doneCount = mine.filter((item) => item.status === "berhasil" || item.status === "gagal" || item.status === "dilewati").length;
    job.successCount = mine.filter((item) => item.status === "berhasil").length;
    job.failCount = mine.filter((item) => item.status === "gagal").length;
    job.skippedCount = mine.filter((item) => item.status === "dilewati").length;
    job.updatedAt = this.iso();
  }

  private held(jobId: string, token: string): MemoryJob | null {
    const job = this.jobs.find((row) => row.id === jobId);
    return job && job.status === "running" && job.leaseToken === token ? job : null;
  }

  private open(no: string) {
    return this.items.some((item) => item.noPesanan === no && (item.status === "queued" || item.status === "running"));
  }

  async enqueue(createdBy: string, items: { noPesanan: string; plannedAction: string | null }[], confirmVoid: boolean) {
    if (!createdBy.trim()) throw new AppError("created_by required");
    const seen = new Set<string>();
    const fresh = items.filter((item) => {
      if (!item.noPesanan || seen.has(item.noPesanan) || this.open(item.noPesanan)) return false;
      seen.add(item.noPesanan);
      return true;
    });
    if (!fresh.length) return { jobId: null, accepted: [] };
    const job: MemoryJob = {
      id: crypto.randomUUID(), createdAt: this.iso(), createdBy, status: "queued", confirmVoid, total: fresh.length, doneCount: 0, successCount: 0,
      failCount: 0, skippedCount: 0, batchId: null, leaseUntil: null, leaseToken: null, invocations: 0, startedAt: null, finishedAt: null, updatedAt: this.iso(), error: null,
    };
    this.jobs.push(job);
    fresh.forEach((item, index) => this.items.push({
      jobId: job.id, noPesanan: item.noPesanan, position: index + 1, plannedAction: item.plannedAction, status: "queued", attempts: 0,
      action: null, accurateId: null, accurateNumber: null, error: null, note: null, finishedAt: null,
    }));
    return { jobId: job.id, accepted: fresh.map((item) => item.noPesanan) };
  }

  async claim(token: string, leaseSeconds: number, maxAttempts: number) {
    const now = this.now();
    const job = [...this.jobs]
      .filter((row) => (row.status === "queued" || row.status === "running") && (!row.leaseUntil || Date.parse(row.leaseUntil) < now))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
    if (!job) return null;
    job.status = "running";
    job.leaseToken = token;
    job.leaseUntil = this.iso(leaseSeconds * 1000);
    job.startedAt = job.startedAt ?? this.iso();
    job.invocations += 1;
    for (const item of this.items) {
      if (item.jobId !== job.id || item.status !== "running") continue;
      if (item.attempts >= Math.max(maxAttempts, 1)) {
        item.status = "gagal";
        item.error = `Proses terhenti ${item.attempts} kali di pesanan ini. Cek faktur di Accurate, lalu sync ulang (faktur yang sudah ada diperbarui, tidak dibuat ganda).`;
        item.finishedAt = this.iso();
      } else {
        item.status = "queued";
        item.finishedAt = null;
      }
    }
    this.recount(job);
    return structuredClone(job);
  }

  async renew(jobId: string, token: string, leaseSeconds: number) {
    const job = this.held(jobId, token);
    if (!job) return false;
    job.leaseUntil = this.iso(leaseSeconds * 1000);
    return true;
  }

  async queuedItems(jobId: string, limit: number) {
    return this.items.filter((item) => item.jobId === jobId && item.status === "queued").sort((a, b) => a.position - b.position).slice(0, limit).map((item) => ({ ...item }));
  }

  async markItem(jobId: string, token: string, noPesanan: string, patch: ItemPatch) {
    const job = this.held(jobId, token);
    if (!job) return false;
    const item = this.items.find((row) => row.jobId === jobId && row.noPesanan === noPesanan);
    if (!item) return false;
    item.status = patch.status;
    if (patch.status === "running") item.attempts += 1;
    item.action = patch.action ?? item.action;
    item.accurateId = patch.accurateId ?? item.accurateId;
    item.accurateNumber = patch.accurateNumber ?? item.accurateNumber;
    if (patch.status !== "running") {
      item.error = patch.error ?? null;
      item.note = patch.note ?? null;
    }
    item.finishedAt = patch.status === "berhasil" || patch.status === "gagal" || patch.status === "dilewati" ? this.iso() : null;
    this.recount(job);
    return true;
  }

  async setBatch(jobId: string, token: string, batchId: string) {
    const job = this.held(jobId, token);
    if (!job) return false;
    job.batchId = batchId;
    return true;
  }

  async release(jobId: string, token: string, status: SyncJobStatus, error: string | null = null) {
    const job = this.jobs.find((row) => row.id === jobId && row.leaseToken === token);
    if (!job) return false;
    job.status = status;
    job.leaseToken = null;
    job.leaseUntil = null;
    job.error = error;
    if (status === "done" || status === "failed") job.finishedAt = this.iso();
    job.updatedAt = this.iso();
    return true;
  }

  async get(jobId: string) {
    const job = this.jobs.find((row) => row.id === jobId);
    return job ? structuredClone(job) : null;
  }

  async recent(limit: number) {
    const jobs = [...this.jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map((job) => structuredClone(job));
    const items: SyncJobItem[] = [];
    for (const job of jobs) items.push(...(await this.listItems(job.id, 0, 25)).items);
    return { jobs, items };
  }

  async listPage(page: number, pageSize: number) {
    const safePage = Math.max(0, page);
    const safeSize = Math.max(1, pageSize);
    const sorted = [...this.jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const jobs = sorted.slice(safePage * safeSize, safePage * safeSize + safeSize).map((job) => structuredClone(job));
    const items: SyncJobItem[] = [];
    for (const job of jobs) items.push(...(await this.listItems(job.id, 0, 25)).items);
    return { jobs, items, total: sorted.length };
  }

  async listItems(jobId: string, page: number, pageSize: number) {
    const safePage = Math.max(0, page);
    const safeSize = Math.max(1, pageSize);
    const mine = this.items.filter((item) => item.jobId === jobId).sort((a, b) => a.position - b.position || a.noPesanan.localeCompare(b.noPesanan));
    return { items: mine.slice(safePage * safeSize, safePage * safeSize + safeSize).map((item) => ({ ...item })), total: mine.length, page: safePage, pageSize: safeSize };
  }

  async openCount() {
    return this.jobs.filter((job) => job.status === "queued" || job.status === "running").length;
  }

  async openNos() {
    return this.items.filter((item) => item.status === "queued" || item.status === "running").map((item) => item.noPesanan);
  }

  async openNosAmong(nos: string[]) {
    const wanted = new Set(nos);
    return this.items.filter((item) => (item.status === "queued" || item.status === "running") && wanted.has(item.noPesanan)).map((item) => item.noPesanan);
  }

  async hasClaimable() {
    const now = this.now();
    return this.jobs.some((row) => (row.status === "queued" || row.status === "running") && (!row.leaseUntil || Date.parse(row.leaseUntil) < now));
  }
}

let local: MemorySyncJobs | null = null;

export function getSyncJobStore(): SyncJobStore {
  if (!supabaseConfigured()) {
    // Local/dev mode only: the queue lives as long as the dev server process.
    local ??= new MemorySyncJobs();
    return local;
  }
  return new SupabaseSyncJobs(createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } }));
}
