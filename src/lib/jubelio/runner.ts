import { getStore } from "@/lib/db";
import { publishNotice } from "@/lib/access/store";
import { AppError } from "@/lib/errors";
import { DEFAULT_JUBELIO_LOCATIONS, ordersMatchingLocations, orderToRawRows, wibDay, wibWindowUtc, type BundleRecord } from "@/lib/jubelio/adapter";
import { draftsForBundleOrders, stampBundleIdentity } from "@/lib/jubelio/bundle-catalog";
import { JubelioClient } from "@/lib/jubelio/client";
import {
  activeRunning,
  claimJob,
  createJob,
  failJob,
  getJob,
  markRunning,
  openJobs,
  promoteNext,
  releaseJob,
  saveBundles,
  saveJob,
  scheduleView,
  bundleMap,
  type PullJob,
} from "@/lib/jubelio/jobs";
import { CLAIM_WAIT_MS, detailBatchSize, LEASE_MS, orchestrate, RECHECK_TRIGGER, STEP_BUDGET_MS, YIELD_MS } from "@/lib/jubelio/schedule";
import { rapikan } from "@/lib/cleanup/rapikan";
import { isRecheckJob, recheckDays, recheckIds, type RecheckListRow } from "@/lib/jubelio/recheck";
import { rapikanMaps } from "@/lib/sample-data";

const PAGE = 50;

type ListResponse = { data?: RecheckListRow[]; totalCount?: number };

export type PullStep = { job: PullJob; busy: boolean };

function retryable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return message === "Waktu langkah habis." || message.startsWith("Jubelio membatasi");
}

export async function beginScheduledPull(trigger: string, actor: string, days: string[]): Promise<PullJob | null> {
  if (!days.length) throw new AppError("Pilih minimal satu tanggal.");
  const plan = orchestrate((await openJobs()).map(scheduleView), { trigger, days }, Date.now());
  for (const id of plan.failIds) {
    await failJob(id, "Tarikan terhenti lebih dari 36 jam dan ditutup agar jadwal berikutnya jalan.");
    await publishNotice({
      kind: "cron",
      title: "Tarikan Jubelio ditutup",
      body: "Job berjalan lebih dari 36 jam dan ditutup agar jadwal baru tidak tertahan.",
      data: { jobId: id },
    });
  }
  if (plan.enqueue) await createJob(plan.enqueue.trigger, actor, plan.enqueue.days, "queued");
  if (plan.start) {
    const created = await createJob(plan.start.trigger, actor, plan.start.days, "queued");
    return (await markRunning(created.id)) ?? created;
  }
  if (plan.promoteId) {
    const promoted = await markRunning(plan.promoteId);
    if (promoted) return promoted;
  }
  if (plan.advanceId) return getJob(plan.advanceId);
  return activeRunning();
}

export async function startPull(trigger: string, actor: string, days: string[]): Promise<PullJob> {
  const job = await beginScheduledPull(trigger, actor, days);
  if (!job) throw new AppError("Tarikan tidak bisa dimulai.");
  return job;
}

export async function advancePull(jobId: string, budgetMs = STEP_BUDGET_MS): Promise<PullStep> {
  const token = crypto.randomUUID();
  const claimed = await claimWithRetry(jobId, token);
  if (!claimed.job) throw new AppError("Job Jubelio tidak ditemukan.");
  if (!claimed.owned) return { job: claimed.job, busy: claimed.job.status === "running" };
  let job = claimed.job;
  const deadline = Date.now() + budgetMs;
  try {
    const client = new JubelioClient();
    if (!client.configured()) {
      job.status = "failed";
      job.error = "JUBELIO_EMAIL dan JUBELIO_PASSWORD belum diisi.";
      await saveJob(job);
      await publishNotice({ kind: "cron", title: "Tarikan Jubelio gagal", body: job.error, data: { jobId } });
      return { job, busy: false };
    }
    while (Date.now() + YIELD_MS < deadline && job.status === "running") {
      const before = JSON.stringify({ day: job.day, page: job.page, pending: job.pendingIds.length, days: job.days.length, list: job.listDone });
      job = await step(job, client, deadline);
      job.leaseToken = token;
      job.leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
      await saveJob(job);
      if (job.status !== "running") break;
      if (before === JSON.stringify({ day: job.day, page: job.page, pending: job.pendingIds.length, days: job.days.length, list: job.listDone })) break;
    }
  } catch (error) {
    if (retryable(error)) {
      job.error = error instanceof Error ? error.message : "Tarikan dijeda.";
      job.leaseToken = token;
      await saveJob(job);
    } else {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : "Tarikan gagal.";
      job.leaseToken = token;
      await saveJob(job);
      await publishNotice({ kind: "cron", title: "Tarikan Jubelio gagal", body: job.error, data: { jobId } });
    }
  } finally {
    await releaseJob(jobId, token);
  }
  const fresh = await getJob(jobId);
  return { job: fresh ?? job, busy: false };
}

async function claimWithRetry(jobId: string, token: string): Promise<{ job: PullJob | null; owned: boolean }> {
  const giveUp = Date.now() + CLAIM_WAIT_MS;
  for (;;) {
    const claimed = await claimJob(jobId, token);
    if (claimed) return { job: claimed, owned: true };
    const current = await getJob(jobId);
    if (!current || current.status !== "running" || Date.now() >= giveUp) return { job: current, owned: false };
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

/** Queue the H-29..H-60 status re-check behind whatever is running. Never writes to Jubelio. */
export async function queueStatusRecheck(today: string, actor = "cron:recheck"): Promise<PullJob | null> {
  return beginScheduledPull(RECHECK_TRIGGER, actor, recheckDays(today));
}

export async function continueRunning(): Promise<PullJob | null> {
  return (await activeRunning()) ?? promoteNext();
}

async function step(job: PullJob, client: JubelioClient, deadline: number): Promise<PullJob> {
  if (!job.day) {
    const next = job.days[0];
    if (!next) {
      job.status = "done";
      await publishNotice({
        kind: "pull",
        title: "Tarikan Jubelio selesai",
        body: `${job.stats.orders} pesanan, ${job.stats.newVersions} versi baru, ${job.stats.reviews} perlu review, ${job.stats.failed} gagal.`,
        data: { jobId: job.id, trigger: job.trigger, ...job.stats },
      });
      return job;
    }
    job.day = next;
    job.days = job.days.slice(1);
    job.page = 1;
    job.listDone = false;
    job.pendingIds = [];
    return job;
  }
  if (!job.listDone) return listPage(job, client, deadline);
  if (job.pendingIds.length) return detailChunk(job, client, deadline);
  job.day = null;
  return job;
}

async function listPage(job: PullJob, client: JubelioClient, deadline: number): Promise<PullJob> {
  const window = wibWindowUtc(job.day!);
  const data = await client.get<ListResponse>("/sales/v2/orders/", {
    page: job.page,
    page_size: PAGE,
    transaction_date_from: window.from,
    transaction_date_to: window.to,
    sort_by: "transaction_date",
    sort_direction: "ASC",
  }, deadline);
  const rows = data.data ?? [];
  const sameDay = rows.filter((row) => wibDay(row.transaction_date) === job.day);
  if (isRecheckJob(job)) {
    // Status re-check (H-29..H-60): detail only for web orders not yet cancel/retur whose status may have changed.
    const nos = sameDay.map((row) => (row.salesorder_no ?? "").trim()).filter(Boolean);
    const current = nos.length ? await (await getStore()).currentStatuses(nos) : new Map<string, string>();
    job.pendingIds.push(...recheckIds(sameDay, current));
  } else {
    for (const row of sameDay) job.pendingIds.push(row.salesorder_id);
  }
  if (rows.length < PAGE) job.listDone = true;
  else job.page += 1;
  return job;
}

async function detailChunk(job: PullJob, client: JubelioClient, deadline: number): Promise<PullJob> {
  const count = detailBatchSize(deadline - Date.now());
  const ids = job.pendingIds.slice(0, count);
  job.pendingIds = job.pendingIds.slice(ids.length);
  try {
    const orders: ApiOrderSafe[] = [];
    for (const id of ids) {
      try {
        orders.push(await client.get<ApiOrderSafe>(`/sales/orders/${id}`, undefined, deadline));
      } catch (error) {
        if (retryable(error)) throw error;
        job.stats.failed += 1;
        job.error = error instanceof Error ? error.message : "Detail gagal.";
      }
    }
    const store = await getStore();
    const settings = await store.getSettings();
    // Empty Pengaturan uses the same default list as order lines. Null would keep every location; [] would drop every line.
    const locations = settings.jubelioLocations?.length ? settings.jubelioLocations : DEFAULT_JUBELIO_LOCATIONS;
    const bundleOrders = ordersMatchingLocations(orders, locations);
    const bundleIds = [...new Set(bundleOrders.flatMap((order) => (order.items ?? []).filter((item) => item.is_bundle && item.item_id).map((item) => item.item_id!)))];
    const known = await bundleMap(bundleIds);
    const missing = bundleIds.filter((id) => !known.has(id));
    const fresh: BundleRecord[] = [];
    for (const id of missing) {
      const detail = await client.get<ItemPayload>(`/inventory/items/${id}`, undefined, deadline);
      const record: BundleRecord = {
        item_id: id,
        item_code: detail.item_code ?? null,
        item_name: detail.item_name ?? detail.description ?? null,
        bundles: (detail.bundles ?? []).map((item) => ({
          item_id: item.item_id,
          item_code: item.item_code,
          item_name: item.item_name,
          qty: item.qty,
          qty_in_base: item.qty_in_base,
          sell_price: item.sell_price,
          price: item.price,
        })),
      };
      fresh.push(record);
      known.set(id, record);
    }
    const stamped = stampBundleIdentity(bundleOrders, known);
    const saving = new Map<number, BundleRecord>();
    for (const record of [...fresh, ...stamped]) saving.set(record.item_id, record);
    await saveBundles([...saving.values()]);
    try {
      const drafts = draftsForBundleOrders(bundleOrders, known);
      if (drafts.length) await store.ensureAutoBundles(drafts);
    } catch {
      // A missing bobot migration must not fail the order import. The admin can create the rows from the Bobot page.
    }
    const maps = await rapikanMaps(store);
    const rawRows = orders.flatMap((order) => orderToRawRows(order, known, { date: job.day, locations }).rows);
    if (rawRows.length) {
      const cleaned = rapikan(rawRows, maps, { from: job.day, to: job.day });
      const imported = await store.importRawLines(cleaned.lines, cleaned.droppedCancels, `jubelio:${job.day}`, job.triggeredBy, { from: job.day, to: job.day }, "api");
      try {
        const { productSeedsFromOrders } = await import("@/lib/jubelio/item-name");
        const { ensureProducts, deactivateSupersededProducts } = await import("@/lib/products/service");
        const { itemLookup } = await import("@/lib/products/name-sync");
        const { publishNotice: notify } = await import("@/lib/access/store");
        const created = await ensureProducts(productSeedsFromOrders(orders, known, { locations }), itemLookup(client, deadline));
        if (imported.newVersions > 0) await deactivateSupersededProducts();
        if (created.length) await notify({ kind: "product", title: "Produk baru belum lengkap", body: `${created.length} SKU baru ditambahkan tanpa kategori atau brand.`, data: { skus: created.slice(0, 20) } });
      } catch {
        // A missing product table or a Jubelio item lookup must not fail the order import.
      }
      job.stats.orders += new Set(rawRows.map((row) => row.noPesanan)).size;
      job.stats.lines += rawRows.length;
      job.stats.newVersions += imported.newVersions;
      job.stats.reviews += imported.reviews;
      if (imported.reviews) {
        await publishNotice({ kind: "review", title: "Nilai belum terpetakan", body: `${imported.reviews} pasangan baru perlu review.`, data: { day: job.day } });
      }
    }
    return job;
  } catch (error) {
    job.pendingIds = [...ids, ...job.pendingIds];
    if (!retryable(error)) throw error;
    job.error = error instanceof Error ? error.message : "Detail dijeda.";
    return job;
  }
}

type ApiOrderSafe = Parameters<typeof orderToRawRows>[0];
type ItemPayload = {
  item_code?: string | null;
  item_name?: string | null;
  description?: string | null;
  bundles?: Array<BundleRecord["bundles"][number] & { sell_price?: number | string | null; price?: number | string | null }>;
};
