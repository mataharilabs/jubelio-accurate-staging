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
import type { PreparedSync, SyncWrite } from "@/lib/db/store";
import type { AppSettings } from "@/lib/db/types";
import { accurateConfigured, accurateEnv, missingAccurateEnv, salesPushEnabled } from "@/lib/env";
import { accurateIntent, booksClosed, isCancelStatus, returnCaseMissing, RETURN_CASE_REQUIRED, wibDate, type AccurateIntentLabel } from "@/lib/domain/phase3";
import { AppError } from "@/lib/errors";

/** Queue actions that delete an invoice or create a Sales Return. They need the confirmed summary. */
export function isVoidAction(label: AccurateIntentLabel | string): boolean {
  return label === "Hapus penjualan" || label === "Buat Retur penjualan";
}

export const VOID_CONFIRM_REQUIRED = "Hapus faktur dan Retur Penjualan perlu konfirmasi ringkasan di halaman Sinkron. Tidak ada data yang dikirim.";
export const NO_INVOICE_NOTE = "Tidak ada faktur di Accurate";

export async function executeSync(nos: string[], by: string, options: { confirmVoid?: boolean } = {}) {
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
  let tokens = await store.getTokens();
  if (!tokens?.accessToken) {
    throw new AppError("Accurate belum terhubung. Buka Koneksi Accurate dan selesaikan OAuth. Tidak ada pesanan yang dikirim.");
  }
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
  const writes: SyncWrite[] = [];
  for (const row of actionable) {
    const item = row.item;
    const intent = row.intent;
    const category = item.row.category;
    const version = item.row.current;
    if (isVoidAction(intent.label)) {
      writes.push(await runVoid({ accessToken: tokens.accessToken, host: opened.host, session: opened.session, settings, by }, item, intent.label));
      continue;
    }
    if (!intent.send) {
      const error = `${intent.label}. Pesanan ini tidak dikirim ke Accurate.`;
      await store.logSync({ actor: by, action: "blocked", noPesanan: version.noPesanan, note: error });
      writes.push({
        noPesanan: version.noPesanan,
        versionId: version.id,
        category,
        action: "update",
        status: "gagal",
        accurateId: item.state?.accurateId ?? null,
        accurateNumber: item.state?.accurateNumber ?? null,
        error,
      });
      continue;
    }
    let action: "create" | "update" = item.state?.accurateId ? "update" : "create";
    try {
      const numberProblem = invoiceNumberError(version.noPesanan);
      if (numberProblem) throw new AppError(numberProblem);
      const name = buyerName(version.customerName);
      const cached = name ? await store.findAccurateCustomer(normalizeCustomerKey(name)) : null;
      if (name && !cached) {
        const missing = missingCustomerScopes(tokens.scope);
        if (missing.length) {
          throw new AppError(`Token Accurate belum mencakup ${missing.join(" ")}. Buka Koneksi Accurate dan klik Hubungkan Accurate lagi.`);
        }
      }
      const resolved = await resolveBuyerCustomer({
        buyerName: name,
        defaultCustomerNo: settings.defaultCustomerNo,
        defaultCustomerName: settings.defaultCustomerName,
        cached,
        lookup: (buyer) => findCustomersByName(tokens.accessToken, opened.host, opened.session, buyer),
        create: (buyer) => createCustomer(tokens.accessToken, opened.host, opened.session, buyer),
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
        const existing = await findSalesInvoiceByNumber(tokens.accessToken, opened.host, opened.session, version.noPesanan);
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
      const preview = buildInvoice(version, settings, accurateId, invoiceUrl(opened.host), customer);
      if (preview.blockedReason) throw new AppError(preview.blockedReason);
      let existingLines: ExistingInvoiceLine[] | undefined;
      if (accurateId) {
        try {
          existingLines = await readSalesInvoiceDetail(tokens.accessToken, opened.host, opened.session, accurateId);
        } catch (error) {
          const detail = safeSyncError(error);
          throw new AppError(detail
            ? `Gagal membaca baris faktur Accurate. Update dibatalkan agar baris tidak bertambah. ${detail}`
            : "Gagal membaca baris faktur Accurate. Update dibatalkan agar baris tidak bertambah.");
        }
      }
      const draft = existingLines
        ? buildInvoice(version, settings, accurateId, invoiceUrl(opened.host), customer, existingLines)
        : preview;
      if (draft.blockedReason) throw new AppError(draft.blockedReason);
      const saved = await saveSalesInvoice(tokens.accessToken, opened.host, opened.session, draft);
      if (accurateId) {
        const savedId = saved.accurateId ?? accurateId;
        let after: ExistingInvoiceLine[];
        try {
          after = await readSalesInvoiceDetail(tokens.accessToken, opened.host, opened.session, savedId);
        } catch (error) {
          const detail = safeSyncError(error);
          writes.push({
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
          });
          continue;
        }
        const mismatch = invoiceQuantityMismatch(version.lines, after);
        if (mismatch) {
          writes.push({
            noPesanan: version.noPesanan,
            versionId: version.id,
            category,
            action,
            status: "gagal",
            accurateId: savedId,
            accurateNumber: saved.accurateNumber,
            error: mismatch,
          });
          continue;
        }
        await store.logSync({
          actor: by,
          action: "sync",
          noPesanan: version.noPesanan,
          note: "Baris faktur Accurate diganti sesuai pesanan web, bukan ditambah.",
        });
      }
      writes.push({
        noPesanan: version.noPesanan,
        versionId: version.id,
        category,
        action,
        status: "berhasil",
        accurateId: saved.accurateId ?? item.state?.accurateId ?? null,
        accurateNumber: saved.accurateNumber,
        error: null,
      });
    } catch (error) {
      writes.push({
        noPesanan: version.noPesanan,
        versionId: version.id,
        category,
        action,
        status: "gagal",
        accurateId: item.state?.accurateId ?? null,
        accurateNumber: item.state?.accurateNumber ?? null,
        error: error instanceof Error ? error.message : "Gagal sync.",
      });
    }
  }
  const batch = await store.recordSync(by, writes, writes.some((item) => item.status === "gagal") ? "Sebagian gagal" : "Selesai");
  return { batch, items: writes };
}

type VoidContext = { accessToken: string; host: string; session: string; settings: AppSettings; by: string };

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
