import {
  createCustomer,
  deleteSalesInvoice,
  findCustomersByName,
  findSalesInvoiceById,
  findSalesInvoiceByNumber,
  findSalesReturnByNumber,
  missingVoidScopes,
  openDatabase,
  readSalesInvoiceDetail,
  readSalesInvoiceForReturn,
  refreshTokens,
  saveSalesInvoice,
  saveSalesReturn,
  tokenNeedsRefresh,
} from "@/lib/accurate/client";
import { buyerName, missingCustomerScopes, normalizeCustomerKey, resolveBuyerCustomer } from "@/lib/accurate/customer";
import { buildInvoice, invoiceNumberError, invoiceQuantityMismatch, invoiceUrl, type ExistingInvoice, type ExistingInvoiceLine } from "@/lib/accurate/invoice";
import { buildSalesReturn, salesReturnNumber } from "@/lib/accurate/sales-return";
import { getStore } from "@/lib/db";
import { loadSkuSyncMapIndex } from "@/lib/products/sku-sync-map-store";
import type { SkuSyncMap } from "@/lib/products/sku-sync-map";
import type { DataStore, PreparedSync, SyncWrite } from "@/lib/db/store";
import type { AppSettings, SyncBatch } from "@/lib/db/types";
import { accurateConfigured, accurateEnv, missingAccurateEnv, salesPushEnabled } from "@/lib/env";
import { accurateIntent, booksClosed, isCancelStatus, returnCaseMissing, RETURN_CASE_REQUIRED, wibDate, type AccurateIntentLabel } from "@/lib/domain/phase3";
import { AppError } from "@/lib/errors";

/** Queue actions that delete an invoice or create a Sales Return. They need the confirmed summary. */
export function isVoidAction(label: AccurateIntentLabel | string): boolean {
  return label === "Hapus penjualan" || label === "Buat Retur penjualan";
}

export const VOID_CONFIRM_REQUIRED = "Hapus faktur dan Retur Penjualan perlu konfirmasi ringkasan di halaman Sinkron. Tidak ada data yang dikirim.";
export const NO_INVOICE_NOTE = "Tidak ada faktur di Accurate";

/**
 * AJ-43: after this much wall time executeSync stops starting new orders and returns them in remaining.
 * The background worker (src/lib/sync-jobs/worker.ts) passes its own, smaller remaining budget.
 */
export const SYNC_TIME_BUDGET_MS = 200_000;

export type ExecuteSyncOptions = {
  confirmVoid?: boolean;
  budgetMs?: number;
  now?: () => number;
  /** AJ-43 background job: write into this batch (one sync_batches row per job) instead of opening and closing one. */
  batch?: SyncBatch;
  /** Called before each order's first Accurate call. Return false to stop (lease lost); the order goes to remaining. */
  beforeOrder?: (noPesanan: string) => Promise<boolean>;
  /** Called right after each order's outcome is saved. */
  onItem?: (write: SyncWrite) => Promise<void>;
};

/**
 * Checks a selection without calling Accurate: queue membership, tutup buku, Retur Case, void confirmation,
 * ACCURATE_SALES_PUSH, confirmed rows, and that Accurate is connected. The enqueue route uses it so the user
 * gets these errors immediately; executeSync repeats it for every chunk because data can change in between.
 */
export async function checkSyncSelection(nos: string[], by: string, options: { confirmVoid?: boolean } = {}) {
  if (!nos.length) throw new AppError("Pilih pesanan yang akan disync.");
  const store = await getStore();
  const prepared = await store.prepareSync(nos);
  if (!prepared.length) throw new AppError("Pesanan yang dipilih tidak ada di antrian.");
  const settingsForIntent = await store.getSettings();
  const described = prepared.map((item) => ({
    item,
    intent: accurateIntent({
      status: item.row.current.status,
      everSynced: Boolean(item.state?.lastSyncedVersionId || item.state?.accurateId),
      orderDay: item.row.current.day,
      ppnReportDate: settingsForIntent.ppnReportDate,
      lossSibling: Boolean(item.row.current.lossSibling),
    }),
  }));
  const closed = described.filter((row) => row.intent.block);
  const silent = described.filter((row) => !row.intent.block && !row.intent.send && row.intent.label.startsWith("Tidak dikirim"));
  const actionable = described.filter((row) => !row.intent.block && !row.intent.label.startsWith("Tidak dikirim"));
  if (!actionable.length) {
    throw new AppError(closed.length && !silent.length
      ? "Cancel pada periode yang sudah tutup buku tidak diproses otomatis. Gunakan Abaikan."
      : "Pesanan ini tidak dikirim ke Accurate. Gunakan Abaikan agar keluar dari antrean.");
  }
  const voids = actionable.filter((row) => isVoidAction(row.intent.label));
  const missingCase = voids.filter((row) => returnCaseMissing({ status: row.item.row.current.status, returnCase: row.item.row.current.returnCase }));
  if (missingCase.length) {
    const shown = missingCase.slice(0, 10).map((row) => row.item.row.noPesanan).join(", ");
    const more = missingCase.length > 10 ? ` dan ${missingCase.length - 10} lainnya` : "";
    throw new AppError(`${missingCase.length} pesanan retur belum punya Retur Case (${shown}${more}). ${RETURN_CASE_REQUIRED} Tidak ada data yang dikirim.`);
  }
  if (voids.length && !options.confirmVoid) throw new AppError(VOID_CONFIRM_REQUIRED);
  if (!salesPushEnabled()) {
    for (const row of actionable) {
      await store.logSync({ actor: by, action: "blocked", noPesanan: row.item.row.noPesanan, note: "ACCURATE_SALES_PUSH belum enabled" });
    }
    const held = closed.length ? ` ${closed.length} pesanan cancel yang sudah tutup buku tidak ikut dan hanya bisa diabaikan.` : "";
    throw new AppError(`Pengiriman penjualan ke Accurate ditahan. Set ACCURATE_SALES_PUSH=enabled hanya setelah SOP disetujui. Tidak ada data yang dikirim.${held}`);
  }
  const blocked = actionable.filter((row) => row.intent.send && !row.item.row.selectable);
  if (blocked.length) {
    throw new AppError(`${blocked.length} pesanan belum dikonfirmasi, dianggap tidak berubah, atau tidak boleh disync (Status saja / Sama).`);
  }
  if (!accurateConfigured() || missingAccurateEnv().length) {
    throw new AppError("Accurate belum terhubung. Isi ACCURATE_CLIENT_ID dan ACCURATE_CLIENT_SECRET, lalu hubungkan di Koneksi Accurate. Tidak ada pesanan yang dikirim.");
  }
  const tokens = await store.getTokens();
  if (!tokens?.accessToken) {
    throw new AppError("Accurate belum terhubung. Buka Koneksi Accurate dan selesaikan OAuth. Tidak ada pesanan yang dikirim.");
  }
  return { store, described, actionable, closed, voids, settings: settingsForIntent, tokens };
}

export async function executeSync(nos: string[], by: string, options: ExecuteSyncOptions = {}) {
  const checked = await checkSyncSelection(nos, by, options);
  const { store, actionable, voids } = checked;
  const settingsForIntent = checked.settings;
  let tokens = checked.tokens;
  if (tokenNeedsRefresh(tokens)) {
    tokens = await refreshTokens(tokens);
    await store.saveTokens(tokens);
  }
  if (voids.length) {
    const missingScopes = missingVoidScopes(tokens.scope, {
      delete: voids.some((row) => row.intent.label === "Hapus penjualan"),
      salesReturn: voids.some((row) => row.intent.label === "Buat Retur penjualan"),
    });
    if (missingScopes.length) {
      throw new AppError(`Token Accurate belum mencakup ${missingScopes.join(" ")}. Buka Koneksi Accurate dan klik Hubungkan Accurate lagi. Tidak ada data yang dikirim.`);
    }
  }
  const settings = settingsForIntent;
  const databaseId = settings.accurateDatabaseId || accurateEnv().databaseId;
  if (!databaseId) throw new AppError("ID database Accurate belum diisi. Isi di Koneksi Accurate.");
  const opened = await openDatabase(tokens.accessToken, databaseId);
  const skuMaps = await loadSkuSyncMapIndex();
  const live = tokens;
  const pushOne = async (row: (typeof actionable)[number]): Promise<SyncWrite> => {
    const item = row.item;
    const intent = row.intent;
    const category = item.row.category;
    const version = item.row.current;
    if (isVoidAction(intent.label)) {
      return runVoid({ accessToken: live.accessToken, host: opened.host, session: opened.session, settings, by, skuMaps }, item, intent.label);
    }
    if (!intent.send) {
      const error = `${intent.label}. Pesanan ini tidak dikirim ke Accurate.`;
      await store.logSync({ actor: by, action: "blocked", noPesanan: version.noPesanan, note: error });
      return {
        noPesanan: version.noPesanan,
        versionId: version.id,
        category,
        action: "update",
        status: "gagal",
        accurateId: item.state?.accurateId ?? null,
        accurateNumber: item.state?.accurateNumber ?? null,
        error,
      };
    }
    let action: "create" | "update" = item.state?.accurateId ? "update" : "create";
    try {
      const numberProblem = invoiceNumberError(version.noPesanan);
      if (numberProblem) throw new AppError(numberProblem);
      const name = buyerName(version.customerName);
      const cached = name ? await store.findAccurateCustomer(normalizeCustomerKey(name)) : null;
      if (name && !cached) {
        const missing = missingCustomerScopes(live.scope);
        if (missing.length) {
          throw new AppError(`Token Accurate belum mencakup ${missing.join(" ")}. Buka Koneksi Accurate dan klik Hubungkan Accurate lagi.`);
        }
      }
      const resolved = await resolveBuyerCustomer({
        buyerName: name,
        defaultCustomerNo: settings.defaultCustomerNo,
        defaultCustomerName: settings.defaultCustomerName,
        cached,
        lookup: (buyer) => findCustomersByName(live.accessToken, opened.host, opened.session, buyer),
        create: (buyer) => createCustomer(live.accessToken, opened.host, opened.session, buyer),
      });
      if (resolved.cache) {
        await store.saveAccurateCustomer({ ...resolved.cache, createdAt: new Date().toISOString() });
      }
      if (resolved.log) {
        await store.logSync({ actor: by, action: "sync", noPesanan: version.noPesanan, note: resolved.log });
      }
      let accurateId = item.state?.accurateId ?? null;
      let reusedNumber: string | null = null;
      if (!accurateId) {
        const existing = await findSalesInvoiceByNumber(live.accessToken, opened.host, opened.session, version.noPesanan);
        if (existing) {
          accurateId = existing.id;
          reusedNumber = existing.number;
          action = "update";
        }
      }
      if (reusedNumber && accurateId) {
        await store.logSync({
          actor: by,
          action: "sync",
          noPesanan: version.noPesanan,
          note: `Faktur Accurate nomor ${reusedNumber} sudah ada (id ${accurateId}). Dipakai untuk update, bukan membuat duplikat.`,
        });
      }
      const customer = { customerNo: resolved.customerNo, customerName: resolved.customerName };
      const preview = buildInvoice(version, settings, accurateId, invoiceUrl(opened.host), customer, null, skuMaps);
      if (preview.blockedReason) throw new AppError(preview.blockedReason);
      let existingLines: ExistingInvoiceLine[] | undefined;
      if (accurateId) {
        try {
          existingLines = await readSalesInvoiceDetail(live.accessToken, opened.host, opened.session, accurateId);
        } catch (error) {
          const detail = safeSyncError(error);
          throw new AppError(detail
            ? `Gagal membaca baris faktur Accurate. Update dibatalkan agar baris tidak bertambah. ${detail}`
            : "Gagal membaca baris faktur Accurate. Update dibatalkan agar baris tidak bertambah.");
        }
      }
      const draft = existingLines
        ? buildInvoice(version, settings, accurateId, invoiceUrl(opened.host), customer, existingLines, skuMaps)
        : preview;
      if (draft.blockedReason) throw new AppError(draft.blockedReason);
      const saved = await saveSalesInvoice(live.accessToken, opened.host, opened.session, draft);
      if (accurateId) {
        const savedId = saved.accurateId ?? accurateId;
        let after: ExistingInvoiceLine[];
        try {
          after = await readSalesInvoiceDetail(live.accessToken, opened.host, opened.session, savedId);
        } catch (error) {
          const detail = safeSyncError(error);
          return {
            noPesanan: version.noPesanan,
            versionId: version.id,
            category,
            action,
            status: "gagal",
            accurateId: savedId,
            accurateNumber: saved.accurateNumber,
            error: detail
              ? `Faktur tersimpan, tetapi baris Accurate tidak bisa dibaca ulang. ${detail}`
              : "Faktur tersimpan, tetapi baris Accurate tidak bisa dibaca ulang.",
          };
        }
        const mismatch = invoiceQuantityMismatch(version.lines, after, skuMaps);
        if (mismatch) {
          return {
            noPesanan: version.noPesanan,
            versionId: version.id,
            category,
            action,
            status: "gagal",
            accurateId: savedId,
            accurateNumber: saved.accurateNumber,
            error: mismatch,
          };
        }
        await store.logSync({
          actor: by,
          action: "sync",
          noPesanan: version.noPesanan,
          note: "Baris faktur Accurate diganti sesuai pesanan web, bukan ditambah.",
        });
      }
      return {
        noPesanan: version.noPesanan,
        versionId: version.id,
        category,
        action,
        status: "berhasil",
        accurateId: saved.accurateId ?? item.state?.accurateId ?? null,
        accurateNumber: saved.accurateNumber,
        error: null,
      };
    } catch (error) {
      return {
        noPesanan: version.noPesanan,
        versionId: version.id,
        category,
        action,
        status: "gagal",
        accurateId: item.state?.accurateId ?? null,
        accurateNumber: item.state?.accurateNumber ?? null,
        error: error instanceof Error ? error.message : "Gagal sync.",
      };
    }
  };
  const now = options.now ?? Date.now;
  const startedAt = now();
  const budgetMs = options.budgetMs ?? SYNC_TIME_BUDGET_MS;
  // AJ-43: the batch row exists before the first Accurate call and every order is saved right after its own
  // Accurate call. A timeout, a crash or a dropped connection can no longer leave Accurate ahead of the web.
  const external = options.batch ?? null;
  const batch = external ?? await store.beginSyncBatch(by, actionable.length);
  const writes: SyncWrite[] = [];
  const remaining: string[] = [];
  let stopped = false;
  try {
    for (const row of actionable) {
      const no = row.item.row.noPesanan;
      if (stopped || (writes.length > 0 && now() - startedAt >= budgetMs)) {
        // Out of time: not started and not failed. The caller sends these again in the next request.
        remaining.push(no);
        continue;
      }
      if (options.beforeOrder && !(await options.beforeOrder(no))) {
        stopped = true;
        remaining.push(no);
        continue;
      }
      const write = await saveOutcome(store, batch, by, await pushOne(row));
      writes.push(write);
      if (options.onItem) await options.onItem(write);
    }
  } finally {
    if (!external) await closeBatch();
  }
  return { batch, items: writes, remaining };

  async function closeBatch() {
    batch.orderCount = writes.length; // orders handed back in remaining belong to the next request's batch
    const failed = writes.some((item) => item.status === "gagal");
    const note = remaining.length ? "Sebagian diproses (batas waktu)" : failed ? "Sebagian gagal" : "Selesai";
    await store.finishSyncBatch(batch, note).catch((error: unknown) => console.error("finishSyncBatch gagal", error));
  }
}

/**
 * Saves one order's outcome right away (batch item, sync_states, sync_log). Accurate has already been changed
 * at this point, so a failed write is retried once and, if it still fails, reported on that order instead of
 * throwing away the rest of the batch. Re-syncing such an order is safe: the invoice number already exists in
 * Accurate, so it is updated, never duplicated.
 */
async function saveOutcome(store: DataStore, batch: SyncBatch, by: string, write: SyncWrite): Promise<SyncWrite> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await store.recordSyncItem(batch, by, write);
      return write;
    } catch (error) {
      last = error;
    }
  }
  console.error("recordSyncItem gagal", write.noPesanan, last instanceof Error ? last.message : last);
  if (write.status !== "berhasil") return write;
  const detail = safeSyncError(last);
  return {
    ...write,
    status: "gagal",
    error: `Accurate sudah diproses, tetapi status di web gagal disimpan${detail ? `: ${detail}` : "."} Sync ulang pesanan ini; faktur yang sudah ada diperbarui, tidak dibuat ganda.`,
  };
}

type VoidContext = { accessToken: string; host: string; session: string; settings: AppSettings; by: string; skuMaps: Map<string, SkuSyncMap> };

/**
 * Cancel/retur for one order, per SOP. Never throws: an Accurate refusal becomes a gagal row and the
 * batch continues with the next order.
 * 1. Find the invoice with a GET: accurate_id first (detail.do?id=), then the order number.
 *    Missing: berhasil + "Tidak ada faktur di Accurate" (the order leaves the queue, nothing is written).
 * 2. Before tutup buku (cancel or retur): sales-invoice/delete.do.
 * 3. Retur after tutup buku: sales-return/save.do with every invoice line (one return per order, RJ-<no>).
 * Cancel after tutup buku never reaches Accurate (Abaikan only); the guard here repeats that rule.
 */
async function runVoid(ctx: VoidContext, item: PreparedSync, label: AccurateIntentLabel): Promise<SyncWrite> {
  const version = item.row.current;
  const base = { noPesanan: version.noPesanan, versionId: version.id, category: item.row.category };
  const closed = booksClosed(version.day, ctx.settings.ppnReportDate);
  const cancel = version.source === "cancel" || isCancelStatus(version.status);
  const wantsReturn = label === "Buat Retur penjualan";
  const knownId = item.state?.accurateId ?? null;
  const refuse = (error: string): SyncWrite => ({
    ...base,
    action: wantsReturn ? "update" : "delete",
    status: "gagal",
    accurateId: knownId,
    accurateNumber: item.state?.accurateNumber ?? null,
    error,
  });
  if (closed && cancel) return refuse("Sudah tutup buku: cancel tidak diproses otomatis dan faktur tidak dihapus. Gunakan Abaikan.");
  if (closed && !wantsReturn) return refuse("Sudah tutup buku: faktur tidak dihapus. Retur dibuat sebagai Retur Penjualan.");
  if (!closed && wantsReturn) return refuse("Belum tutup buku: retur menghapus faktur, bukan membuat Retur Penjualan. Muat ulang antrean.");
  if (wantsReturn && returnCaseMissing({ status: version.status, returnCase: version.returnCase })) return refuse(RETURN_CASE_REQUIRED);
  let invoice: ExistingInvoice | null = null;
  try {
    if (knownId) invoice = await findSalesInvoiceById(ctx.accessToken, ctx.host, ctx.session, knownId);
    if (!invoice && !invoiceNumberError(version.noPesanan)) {
      invoice = await findSalesInvoiceByNumber(ctx.accessToken, ctx.host, ctx.session, version.noPesanan);
    }
    if (!invoice) {
      return { ...base, action: "delete", status: "berhasil", accurateId: null, accurateNumber: null, error: null, note: NO_INVOICE_NOTE };
    }
    if (!wantsReturn) {
      await deleteSalesInvoice(ctx.accessToken, ctx.host, ctx.session, invoice.id);
      const why = cancel ? "cancel" : `retur Case ${version.returnCase ?? "-"}`;
      return {
        ...base,
        action: "delete",
        status: "berhasil",
        accurateId: invoice.id,
        accurateNumber: invoice.number,
        error: null,
        note: `Faktur Accurate ${invoice.number || version.noPesanan} (id ${invoice.id}) dihapus karena ${why}, sebelum tutup buku.`,
      };
    }
    const number = salesReturnNumber(version.noPesanan);
    const existing = await findSalesReturnByNumber(ctx.accessToken, ctx.host, ctx.session, number);
    if (existing) {
      return {
        ...base,
        action: "update",
        status: "berhasil",
        accurateId: invoice.id,
        accurateNumber: invoice.number,
        error: null,
        note: `Retur Penjualan ${existing.number} sudah ada di Accurate (id ${existing.id}). Tidak dibuat ulang.`,
      };
    }
    const detail = await readSalesInvoiceForReturn(ctx.accessToken, ctx.host, ctx.session, invoice.id);
    const draft = buildSalesReturn({
      order: version,
      invoice: { ...detail, id: detail.id || invoice.id, number: detail.number || invoice.number },
      returnCase: version.returnCase as 1 | 2 | 3,
      settings: ctx.settings,
      transDay: wibDate(),
      skuMaps: ctx.skuMaps,
    });
    if (draft.blockedReason) throw new AppError(draft.blockedReason);
    const saved = await saveSalesReturn(ctx.accessToken, ctx.host, ctx.session, draft);
    return {
      ...base,
      action: "update",
      status: "berhasil",
      accurateId: invoice.id,
      accurateNumber: invoice.number,
      error: null,
      note: `Retur Penjualan ${saved.accurateNumber ?? number} dibuat di Accurate untuk faktur ${invoice.number || version.noPesanan} (Case ${version.returnCase}), setelah tutup buku.`,
    };
  } catch (error) {
    const detail = safeSyncError(error);
    const prefix = wantsReturn ? "Accurate menolak Retur Penjualan." : invoice ? "Accurate menolak penghapusan faktur." : "Gagal membaca faktur Accurate.";
    return {
      ...refuse(detail ? `${prefix} ${detail}` : prefix),
      accurateId: invoice?.id ?? knownId,
      accurateNumber: invoice?.number ?? item.state?.accurateNumber ?? null,
    };
  }
}

/** Accurate error text for a sync log. Drops anything that looks like a credential. */
function safeSyncError(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : "";
  if (!message || /bearer|access_token|refresh_token|authorization|client_secret/i.test(message)) return "";
  return message.slice(0, 300);
}
