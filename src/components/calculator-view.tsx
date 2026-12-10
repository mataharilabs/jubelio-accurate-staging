"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, useClientPage, usePageSize } from "@/components/ui/pager";
import { channelFeesAreZero, normalizeChannelFees, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { parseQuantity, percentOverLimitWarnings } from "@/lib/calculator/percent-input";
import {
  applyHistoryPrefill,
  CALCULATOR_CHANNELS,
  formatHistoryMonth,
  channelKey,
  defaultCalculatorInput,
  defaultChannelFees,
  formatDeduction,
  simulateCalculator,
  type AmountMode,
  type CalculatorHistory,
  type CalculatorSource,
  type CalculatorInput,
  type ChannelFeeInput,
  type ChannelSimulation,
  type HistoryChannel,
} from "@/lib/domain/profit-calculator";
import { applyPriceListPrices, OFFLINE_PRICE_CHANNELS, productChannels, productPrefill, type CalculatorProductData } from "@/lib/calculator/product-prefill";
import { attachSavedScenario } from "@/lib/calculator/scenario-save";
import { channelLabel, defaultPriceListSettings, normalizePriceListSettings, type PriceListSettings } from "@/lib/pricelist/pricing";
import { sellerSimulationLines } from "@/lib/calculator/simulation-lines";
import { formatDateTime, formatNumber, rp } from "@/lib/format";

type ProductHit = { sku: string; name: string };
type ScenarioRow = { id: string; name: string; sku: string | null; payload: CalculatorInput; createdBy: string; createdAt: string; updatedAt: string; canDelete?: boolean };
type ChannelForm = { channel: string; admin: string; payment: string; service: string; fixed: string; price: string };
type FormState = {
  hpp: string;
  price: string;
  marketingMode: AmountMode;
  marketing: string;
  discountMode: AmountMode;
  discount: string;
  voucherMode: AmountMode;
  voucher: string;
  voucherMax: string;
  voucherMin: string;
  platformPct: string;
  sellerPct: string;
  affiliate: string;
  packing: string;
  qty: string;
  target: string;
  ignoreVoucher: boolean;
  excludePpn: boolean;
  source: CalculatorSource;
  channels: ChannelForm[];
};

/** Only these channels are platform fees; Internal and Offline rows stay in the simulation only. */
const STANDARD_KEYS = new Set<string>(CALCULATOR_CHANNELS.map((channel) => channelKey(channel)));

const SOURCE_LABEL: Record<CalculatorSource, string> = {
  product: "Data produk",
  history: "Histori 3 bulan",
  manual: "Isi manual",
};

const REVENUE_HINT = "Revenue = nilai penjualan / jumlah unit. Nilai penjualan = (harga jual − diskon jual) × unit − diskon voucher, dan voucher hanya mengurangi bila berlaku.";

function parseNum(value: string): number {
  if (!value.trim()) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseNullable(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  return String(Math.round(value * 10000) / 10000);
}

function channelForms(rows: ChannelFeeInput[]): ChannelForm[] {
  const pending = new Map(rows.map((row) => [channelKey(row.channel), row]));
  const base = defaultChannelFees().map((row) => {
    const found = pending.get(channelKey(row.channel));
    pending.delete(channelKey(row.channel));
    return toChannelForm(found ?? row);
  });
  for (const extra of pending.values()) {
    if (extra.channel.trim()) base.push(toChannelForm(extra));
  }
  return base;
}

function toChannelForm(row: ChannelFeeInput): ChannelForm {
  return {
    channel: row.channel,
    admin: text(row.adminPct),
    payment: text(row.paymentPct),
    service: text(row.servicePct),
    fixed: text(row.fixedPerOrder),
    price: row.sellingPrice != null && row.sellingPrice > 0 ? text(row.sellingPrice) : "",
  };
}

/** Replace only the fee numbers, by channel. Channel prices and extra rows (Internal, Offline) stay. */
function withFees(rows: ChannelForm[], fees: ChannelFeeRow[]): ChannelForm[] {
  const byKey = new Map(fees.map((fee) => [channelKey(fee.channel), fee]));
  const seen = new Set<string>();
  const out = rows.map((row) => {
    const key = channelKey(row.channel);
    const fee = byKey.get(key);
    if (!fee) return row;
    seen.add(key);
    return { ...row, admin: text(fee.adminPct), payment: text(fee.paymentPct), service: text(fee.servicePct), fixed: text(fee.fixedPerOrder) };
  });
  for (const fee of fees) {
    if (!seen.has(channelKey(fee.channel))) out.push(toChannelForm(fee));
  }
  return out;
}

function feeRowsFromForm(rows: ChannelForm[]): ChannelFeeRow[] {
  return rows.map((row) => ({
    channel: row.channel,
    adminPct: parseNum(row.admin),
    paymentPct: parseNum(row.payment),
    servicePct: parseNum(row.service),
    fixedPerOrder: parseNum(row.fixed),
  }));
}

function blankForm(): FormState {
  const base = defaultCalculatorInput();
  return {
    hpp: "",
    price: "",
    marketingMode: "percent",
    marketing: "",
    discountMode: "percent",
    discount: "",
    voucherMode: "percent",
    voucher: "",
    voucherMax: "",
    voucherMin: "",
    platformPct: "0",
    sellerPct: "100",
    affiliate: "",
    packing: "",
    qty: "1",
    target: "10",
    ignoreVoucher: false,
    excludePpn: false,
    source: "manual",
    channels: channelForms(base.channels),
  };
}

function formFromInput(value: CalculatorInput): FormState {
  return {
    hpp: text(value.hpp),
    price: text(value.sellingPrice),
    marketingMode: value.marketing.mode,
    marketing: text(value.marketing.value),
    discountMode: value.discount.mode,
    discount: text(value.discount.value),
    voucherMode: value.voucher.discount.mode,
    voucher: text(value.voucher.discount.value),
    voucherMax: value.voucher.maxDiscount == null ? "" : text(value.voucher.maxDiscount),
    voucherMin: value.voucher.minSpend == null ? "" : text(value.voucher.minSpend),
    platformPct: text(value.voucher.platformPct),
    sellerPct: text(value.voucher.sellerPct),
    affiliate: text(value.affiliatePct),
    packing: text(value.packingPerOrder),
    qty: text(value.quantity),
    target: text(value.targetMarginPct),
    ignoreVoucher: value.ignoreVoucher === true,
    excludePpn: value.excludePpn === true,
    source: value.source ?? "manual",
    channels: channelForms(value.channels),
  };
}

function toInput(form: FormState): CalculatorInput {
  return {
    hpp: parseNum(form.hpp),
    sellingPrice: parseNum(form.price),
    marketing: { mode: form.marketingMode, value: parseNum(form.marketing) },
    discount: { mode: form.discountMode, value: parseNum(form.discount) },
    voucher: {
      discount: { mode: form.voucherMode, value: parseNum(form.voucher) },
      maxDiscount: parseNullable(form.voucherMax),
      minSpend: parseNullable(form.voucherMin),
      platformPct: parseNum(form.platformPct),
      sellerPct: parseNum(form.sellerPct),
    },
    affiliatePct: parseNum(form.affiliate),
    packingPerOrder: parseNum(form.packing),
    channels: form.channels.map((row) => {
      const price = parseNum(row.price);
      return {
        channel: row.channel,
        adminPct: parseNum(row.admin),
        paymentPct: parseNum(row.payment),
        servicePct: parseNum(row.service),
        fixedPerOrder: parseNum(row.fixed),
        ...(price > 0 ? { sellingPrice: price } : {}),
      };
    }),
    quantity: parseQuantity(form.qty),
    targetMarginPct: form.target.trim() ? parseNum(form.target) : 10,
    ...(form.ignoreVoucher ? { ignoreVoucher: true } : {}),
    ...(form.excludePpn ? { excludePpn: true } : {}),
    source: form.source,
  };
}

function moneyClass(value: number): string {
  if (value > 0) return "up";
  if (value < 0) return "dn";
  return "";
}

function applyShare(other: string, edited: string, which: "platform" | "seller"): { platformPct: string; sellerPct: string } {
  const platformN = Number(which === "platform" ? edited : other);
  const sellerN = Number(which === "seller" ? edited : other);
  if (!Number.isFinite(platformN) || !Number.isFinite(sellerN) || platformN + sellerN <= 100) {
    return which === "platform" ? { platformPct: edited, sellerPct: other } : { platformPct: other, sellerPct: edited };
  }
  if (which === "platform") return { platformPct: edited, sellerPct: text(Math.max(0, 100 - platformN)) };
  return { platformPct: text(Math.max(0, 100 - sellerN)), sellerPct: edited };
}

export function CalculatorView() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [form, setForm] = useState<FormState>(blankForm);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProductHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [openHits, setOpenHits] = useState(false);
  const [sku, setSku] = useState("");
  const [productName, setProductName] = useState("");
  const [historyNote, setHistoryNote] = useState("");
  const [historyWarnings, setHistoryWarnings] = useState<string[]>([]);
  const [feeSources, setFeeSources] = useState<HistoryChannel[]>([]);
  const [scenarioName, setScenarioName] = useState("");
  const [loadedScenarioId, setLoadedScenarioId] = useState<string | null>(null);
  const editorGeneration = useRef(0);
  const [scenarioQuery, setScenarioQuery] = useState("");
  const [scenarioQueryDebounced, setScenarioQueryDebounced] = useState("");
  const [scenarios, setScenarios] = useState<ScenarioRow[]>([]);
  const [scenarioTotal, setScenarioTotal] = useState(0);
  const [scenarioPage, setScenarioPage] = useState(0);
  const [listVersion, setListVersion] = useState(0);
  const [scenarioLoading, setScenarioLoading] = useState(true);
  const [scenarioError, setScenarioError] = useState("");
  const [picked, setPicked] = useState<Record<string, ScenarioRow>>({});
  const [pageSize, setPageSize, hydrated] = usePageSize("calculator-scenarios", 25);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [sharedFees, setSharedFees] = useState<ChannelFeeRow[] | null>(null);
  const [canEditFees, setCanEditFees] = useState(false);
  const [sharedMissing, setSharedMissing] = useState(false);
  const [sharedFeeError, setSharedFeeError] = useState("");
  const [sharedFeeAttempt, setSharedFeeAttempt] = useState(0);
  const [productData, setProductData] = useState<CalculatorProductData | null>(null);
  const [productNotes, setProductNotes] = useState<string[]>([]);
  const [listSettings, setListSettings] = useState<PriceListSettings>(defaultPriceListSettings);
  const historyToken = useRef(0);
  const scenarioToken = useRef(0);

  const model = useMemo(() => toInput(form), [form]);
  const results = useMemo(() => simulateCalculator(model), [model]);
  const paged = useClientPage(results, "calculator-results", 25);
  const pickedCount = Object.keys(picked).length;
  const shownScenarios = useMemo(() => {
    const term = scenarioQueryDebounced.toLowerCase();
    if (!term) return scenarios;
    return scenarios.filter((row) => row.name.toLowerCase().includes(term));
  }, [scenarios, scenarioQueryDebounced]);
  const visibleIds = shownScenarios.map((row) => row.id);
  const allVisiblePicked = visibleIds.length > 0 && visibleIds.every((id) => picked[id]);

  async function loadScenarios(page: number, size: number, q: string) {
    const token = scenarioToken.current + 1;
    scenarioToken.current = token;
    setScenarioLoading(true);
    try {
      const result = await api<{ rows: ScenarioRow[]; total: number }>("/api/calculator/scenarios?page=" + page + "&pageSize=" + size + "&q=" + encodeURIComponent(q));
      if (token !== scenarioToken.current) return;
      setScenarios(result.rows);
      setScenarioTotal(result.total);
      setScenarioError("");
      setAllowed(true);
      setPicked((current) => {
        let changed = false;
        const next = { ...current };
        for (const row of result.rows) {
          if (next[row.id]) {
            next[row.id] = row;
            changed = true;
          }
        }
        return changed ? next : current;
      });
    } catch (error) {
      if (token !== scenarioToken.current) return;
      const message = error instanceof Error ? error.message : "Gagal memuat skenario.";
      if (/izin/i.test(message)) {
        setAllowed(false);
        return;
      }
      setScenarioError(message);
      reported(error, "Gagal memuat skenario.");
      setAllowed(true);
    } finally {
      if (token !== scenarioToken.current) return;
      setScenarioLoading(false);
    }
  }

  // Biaya platform bersama (juga dipakai Kategori). Hanya mengisi simulasi yang masih kosong.
  useEffect(() => {
    let cancel = false;
    setSharedFeeError("");
    api<{ fees: ChannelFeeRow[]; missing: boolean; canEdit: boolean }>("/api/channel-fees")
      .then((result) => {
        if (cancel) return;
        const fees = normalizeChannelFees(result.fees);
        setSharedFees(fees);
        setCanEditFees(result.canEdit);
        setSharedMissing(result.missing);
        setForm((current) => {
          const pristine = !current.hpp.trim() && !current.price.trim() && channelFeesAreZero(feeRowsFromForm(current.channels));
          return pristine ? { ...current, channels: channelForms(fees) } : current;
        });
      })
      .catch((error: unknown) => {
        if (cancel) return;
        setSharedFees(null);
        setSharedMissing(false);
        setSharedFeeError(error instanceof Error ? error.message : "Gagal memuat biaya bersama.");
      });
    return () => { cancel = true; };
  }, [sharedFeeAttempt]);

  useEffect(() => {
    let cancel = false;
    api<{ settings: PriceListSettings }>("/api/price-list/settings")
      .then((result) => { if (!cancel) setListSettings(normalizePriceListSettings(result.settings)); })
      .catch(() => undefined);
    return () => { cancel = true; };
  }, []);

  async function saveSharedFees() {
    try {
      const saved = await api<{ fees: ChannelFeeRow[] }>("/api/channel-fees", { method: "PUT", body: JSON.stringify({ fees: feeRowsFromForm(form.channels).filter((row) => STANDARD_KEYS.has(channelKey(row.channel))) }) });
      setSharedFees(normalizeChannelFees(saved.fees));
      setSharedMissing(false);
      reportedOk("Biaya platform disimpan sebagai biaya default. Kategori tanpa biaya khusus memakai angka ini.");
    } catch (error) {
      reported(error, "Gagal menyimpan biaya platform.");
    }
  }

  const scenarioQuerySeen = useRef("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = scenarioQuery.trim().slice(0, 80);
      setScenarioQueryDebounced(next);
      if (scenarioQuerySeen.current !== next) {
        scenarioQuerySeen.current = next;
        setScenarioPage(0);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [scenarioQuery]);

  useEffect(() => {
    if (!hydrated) return;
    void loadScenarios(scenarioPage, pageSize, scenarioQueryDebounced);
  }, [hydrated, scenarioPage, pageSize, scenarioQueryDebounced, listVersion]);

  useEffect(() => {
    const term = query.trim();
    if (term.length < 1) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let cancel = false;
    const timer = window.setTimeout(() => {
      api<{ rows: ProductHit[] }>("/api/calculator/products?q=" + encodeURIComponent(term))
        .then((result) => { if (!cancel) setHits(result.rows); })
        .catch((error) => {
          if (cancel) return;
          setHits([]);
          reported(error, "Gagal mencari produk.");
        })
        .finally(() => { if (!cancel) setSearching(false); });
    }, 300);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  function describeHistory(history: CalculatorHistory): string {
    const hpp = history.dpp == null ? "" : ` HPP inkl. PPN ${rp(history.hpp)} dari DPP ${rp(history.dpp)}${history.hppPeriod ? `, periode ${history.hppPeriod.slice(0, 7)}` : ""}${history.hppCarried ? ", dibawa dari bulan sebelumnya" : ""}.`;
    return history.note + hpp;
  }

  async function applyHistory(scope: "all" | "fees", targetSku: string, nameFallback = productName) {
    const token = historyToken.current + 1;
    historyToken.current = token;
    setHistoryBusy(true);
    try {
      const history = await api<CalculatorHistory>("/api/calculator/history?sku=" + encodeURIComponent(targetSku));
      if (token !== historyToken.current) return;
      setForm((current) => {
        const next = formFromInput(applyHistoryPrefill(toInput(current), history, scope));
        // Histori memakai satu harga jual untuk semua channel.
        return scope === "all" ? { ...next, source: "history", channels: next.channels.map((row) => ({ ...row, price: "" })) } : next;
      });
      if (scope === "all") setProductNotes([]);
      setProductName(history.name || nameFallback);
      setHistoryNote(describeHistory(history));
      setHistoryWarnings(history.warnings ?? []);
      setFeeSources(history.channels.filter((row) => row.covered && row.month));
      reportedOk(history.warnings?.length ? "Histori dimuat. Periksa peringatan settlement." : scope === "fees" ? "Biaya channel diisi dari histori." : "Input diisi dari histori.");
    } catch (error) {
      if (token === historyToken.current) reported(error, "Gagal membaca histori.");
    } finally {
      if (token === historyToken.current) setHistoryBusy(false);
    }
  }

  async function readProductData(targetSku: string): Promise<CalculatorProductData | null> {
    try {
      const data = await api<CalculatorProductData>("/api/calculator/product-data?sku=" + encodeURIComponent(targetSku));
      setProductData(data);
      setListSettings(normalizePriceListSettings(data.settings));
      return data;
    } catch (error) {
      reported(error, "Gagal membaca data produk.");
      setProductData(null);
      return null;
    }
  }

  /** Data produk: HPP master, price list, and the category's fees. A missing SRP falls back to the history price. */
  async function applyProduct(targetSku: string, known?: CalculatorProductData | null) {
    const token = historyToken.current + 1;
    historyToken.current = token;
    setHistoryBusy(true);
    try {
      const data = known ?? await readProductData(targetSku);
      if (!data || token !== historyToken.current) return;
      let historyPrice: number | null = null;
      if (!(data.srp != null && data.srp > 0)) {
        const history = await api<CalculatorHistory>("/api/calculator/history?sku=" + encodeURIComponent(targetSku)).catch(() => null);
        historyPrice = history?.avgSellingPrice ?? null;
      }
      if (token !== historyToken.current) return;
      setForm((current) => formFromInput(productPrefill(toInput(current), data, historyPrice).input));
      const filled = productPrefill(toInput(form), data, historyPrice);
      setProductName(data.name);
      setProductNotes(filled.notes);
      setHistoryNote("Data produk" + (data.categoryName ? ": kategori " + data.categoryName : "") + (filled.basis === "srp" ? ", SRP " + rp(data.srp) : "") + (data.hpp != null ? ", HPP inkl. PPN " + rp(data.hpp) : "") + ". Biaya platform: " + (data.feeSource === "category" ? "biaya kategori" : "biaya default") + ".");
      setHistoryWarnings([]);
      setFeeSources([]);
      reportedOk("Input diisi dari data produk.");
    } finally {
      if (token === historyToken.current) setHistoryBusy(false);
    }
  }

  async function chooseProduct(hit: ProductHit) {
    setSku(hit.sku);
    setProductName(hit.name);
    setQuery("");
    setOpenHits(false);
    setHits([]);
    setProductNotes([]);
    const data = await readProductData(hit.sku);
    if (data?.categoryId) await applyProduct(hit.sku, data);
    else await applyHistory("all", hit.sku, hit.name);
  }

  function chooseSource(next: CalculatorSource) {
    if (next === "product" && sku) void applyProduct(sku);
    else if (next === "history" && sku) void applyHistory("all", sku);
    else {
      setForm((current) => ({ ...current, source: next }));
      if (next === "manual") setProductNotes(["Isi manual: semua angka diketik sendiri. Tombol di tabel biaya tetap bisa dipakai untuk mengisi biaya atau harga channel."]);
    }
  }

  function priceListChannels() {
    const input = toInput(form);
    const main = input.sellingPrice;
    if (!(main > 0)) {
      reported(new Error("Isi perkiraan harga jual (SRP) dulu."));
      return;
    }
    const have = new Set(input.channels.map((row) => channelKey(row.channel)));
    const extra = productChannels([]).filter((row) => !have.has(channelKey(row.channel)));
    setForm({ ...form, channels: channelForms(applyPriceListPrices([...input.channels, ...extra], main, listSettings)) });
  }

  function clearChannelPrices() {
    setForm((current) => ({ ...current, channels: current.channels.map((row) => ({ ...row, price: "" })) }));
  }

  function patchChannel(index: number, patch: Partial<ChannelForm>) {
    setForm((current) => ({
      ...current,
      channels: current.channels.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row),
    }));
  }

  function toggleScenario(row: ScenarioRow) {
    setPicked((current) => {
      const next = { ...current };
      if (next[row.id]) delete next[row.id];
      else next[row.id] = row;
      return next;
    });
  }

  function toggleVisible() {
    setPicked((current) => {
      const next = { ...current };
      if (allVisiblePicked) {
        for (const id of visibleIds) delete next[id];
      } else {
        for (const row of shownScenarios) next[row.id] = row;
      }
      return next;
    });
  }

  async function saveScenario(mode: "update" | "create") {
    const generation = editorGeneration.current;
    try {
      const saved = await api<{ id: string }>("/api/calculator/scenarios", {
        method: "POST",
        body: JSON.stringify({
          name: scenarioName,
          sku,
          input: toInput(form),
          mode,
          id: mode === "update" ? loadedScenarioId : null,
        }),
      });
      if (attachSavedScenario(generation, editorGeneration.current)) setLoadedScenarioId(saved.id);
      setScenarioPage(0);
      setListVersion((version) => version + 1);
      reportedOk(mode === "update" ? "Skenario diperbarui." : "Skenario baru disimpan.");
    } catch (error) {
      reported(error, "Gagal menyimpan skenario.");
    }
  }

  async function removeScenario(id: string) {
    if (!window.confirm("Hapus skenario ini?")) return;
    await api("/api/calculator/scenarios", { method: "DELETE", body: JSON.stringify({ id }) });
    setPicked((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    if (loadedScenarioId === id) editorGeneration.current += 1;
    setLoadedScenarioId((current) => current === id ? null : current);
    const nextPage = scenarios.length === 1 && scenarioPage > 0 ? scenarioPage - 1 : scenarioPage;
    setScenarioPage(nextPage);
    setListVersion((version) => version + 1);
    reportedOk("Skenario dihapus.");
  }

  async function exportScenarios() {
    const rows = Object.values(picked);
    if (!rows.length) return;
    if (rows.length > 200) {
      reported(new Error("Maksimal 200 skenario per export. Kurangi centang lalu coba lagi."));
      return;
    }
    try {
      const response = await fetch("/api/calculator/scenarios/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rows: rows.map((row) => ({ name: row.name, sku: row.sku, payload: row.payload })),
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({ error: "Gagal mengekspor." }));
        throw new Error(payload.error || "Gagal mengekspor.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "skenario-kalkulator.xlsx";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      reportedOk("Excel skenario diunduh.");
    } catch (error) {
      reported(error, "Gagal mengekspor skenario.");
    }
  }

  if (allowed === null) return <div className="note"><Spinner /> Memuat…</div>;
  if (allowed === false) return <div className="note">Tidak punya izin untuk kalkulator. Perlu izin melihat dashboard.</div>;

  const shareSum = parseNum(form.platformPct) + parseNum(form.sellerPct);
  const percentWarnings = percentOverLimitWarnings([
    { label: "Marketing", mode: form.marketingMode, value: form.marketing },
    { label: "Diskon penjual", mode: form.discountMode, value: form.discount, zerosSales: true },
    { label: "Diskon pembeli (voucher)", mode: form.voucherMode, value: form.voucher, zerosSales: true },
  ]);

  return (
    <div className="grid">
      <div className="note">
        Perkiraan laba sebelum ikut kampanye atau meluncurkan produk. Nilai penjualan = (harga jual − diskon jual) × unit − diskon voucher co-funded bila voucher berlaku.
        Yang dibayar pembeli sama dengan nilai penjualan. Profit penjual mengurangi HPP, bagian voucher yang ditanggung penjual, biaya platform, biaya packing, marketing, dan komisi afiliasi.
        Subsidi platform tidak mengurangi profit. Laba produk di dashboard tidak memasukkan marketing; kalkulator ini memasukkannya karena marketing adalah biaya kampanye.
      </div>

      <section className="card">
        <h3>Skenario tersimpan</h3>
        <div className="filters">
          <div className="f" style={{ minWidth: 220, flex: 1 }}><label htmlFor="calc-name">Nama skenario</label><input id="calc-name" maxLength={160} value={scenarioName} onChange={(event) => setScenarioName(event.target.value)} /></div>
          <ActionButton className="btn pri" disabled={!scenarioName.trim()} onClick={() => saveScenario("update")}>Simpan perubahan</ActionButton>
          <ActionButton className="btn" disabled={!scenarioName.trim()} onClick={() => saveScenario("create")}>Simpan sebagai baru</ActionButton>
        </div>
        <p className="small mut mt">{loadedScenarioId ? "Skenario ini sedang dimuat. Simpan perubahan memperbarui baris yang sama. Simpan sebagai baru menolak nama yang sudah Anda pakai." : "Simpan perubahan memperbarui skenario Anda yang namanya sama. Simpan sebagai baru membuat salinan hanya jika nama belum dipakai."}</p>
        <div className="filters mt">
          <div className="f" style={{ minWidth: 220, flex: 1 }}>
            <label htmlFor="calc-scenario-q">Cari nama skenario</label>
            <input id="calc-scenario-q" maxLength={80} value={scenarioQuery} placeholder="Filter nama, tidak peduli huruf besar" onChange={(event) => setScenarioQuery(event.target.value)} />
          </div>
          <ActionButton className="btn" disabled={!pickedCount} onClick={exportScenarios}>Export Excel</ActionButton>
          {pickedCount ? <span className="small mut">{pickedCount} dipilih</span> : null}
        </div>
        {scenarioError ? <div className="badbox mt">{scenarioError}</div> : null}
        <TableShell className="tablecard mt" loading={scenarioLoading}>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Pilih semua yang terlihat"
                      checked={allVisiblePicked}
                      onChange={toggleVisible}
                    />
                  </th>
                  <th>Nama</th>
                  <th>SKU</th>
                  <th>Diperbarui</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {!scenarioLoading && !shownScenarios.length ? <tr><td colSpan={5} className="mut">{scenarioQueryDebounced ? "Tidak ada skenario dengan nama itu." : "Belum ada skenario."}</td></tr> : null}
                {shownScenarios.map((row) => (
                  <tr key={row.id}>
                    <td data-label="Pilih">
                      <input
                        type="checkbox"
                        aria-label={`Pilih ${row.name}`}
                        checked={Boolean(picked[row.id])}
                        onChange={() => toggleScenario(row)}
                      />
                    </td>
                    <td data-label="Nama">{row.name}</td>
                    <td data-label="SKU">{row.sku || "Produk baru"}<div className="small mut">{SOURCE_LABEL[row.payload.source ?? "manual"]}</div></td>
                    <td data-label="Diperbarui">{formatDateTime(row.updatedAt)}</td>
                    <td data-label="">
                      <button type="button" className="btn sm" onClick={() => { editorGeneration.current += 1; setForm(formFromInput(row.payload)); setSku(row.sku ?? ""); setProductName(""); setProductData(null); setProductNotes([]); setHistoryNote((row.sku ? "" : "Simulasi produk baru. ") + "Sumber data saat disimpan: " + SOURCE_LABEL[row.payload.source ?? "manual"] + ". Angka dimuat apa adanya; pilih sumber data lagi untuk mengambil data terbaru."); setHistoryWarnings([]); setFeeSources([]); setScenarioName(row.name); setLoadedScenarioId(row.id); }}>Muat</button>
                      {row.canDelete === false ? null : <button type="button" className="btn sm danger" onClick={() => void removeScenario(row.id).catch((error) => reported(error))}>Hapus</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="small mut" style={{ padding: "8px 12px" }}>Centang header untuk pilih semua yang terlihat. Export memakai skenario yang dicentang, termasuk dari halaman lain.</div>
          <Pager page={scenarioPage} pageSize={pageSize} total={scenarioTotal} shown={shownScenarios.length} onPage={setScenarioPage} onPageSize={(size) => { setPageSize(size); setScenarioPage(0); }} />
        </TableShell>
      </section>

      <section className="card">
        <h3>Produk <small>kosongkan untuk simulasi produk baru</small></h3>
        <div className="filters">
          <div className="f" style={{ minWidth: 280, flex: 1, position: "relative" }}>
            <label htmlFor="calc-product">Cari SKU atau nama</label>
            <input
              id="calc-product"
              value={query}
              placeholder="Ketik minimal 1 huruf"
              autoComplete="off"
              onFocus={() => setOpenHits(true)}
              onChange={(event) => { setQuery(event.target.value); setOpenHits(true); }}
            />
            {openHits && query.trim() ? (
              <div className="card" style={{ position: "absolute", zIndex: 30, left: 0, right: 0, top: "100%", maxHeight: 240, overflow: "auto", padding: 6 }}>
                {searching ? <div className="small mut"><Spinner /> Mencari…</div> : null}
                {!searching && !hits.length ? <div className="small mut">Tidak ada produk.</div> : null}
                {hits.map((hit) => (
                  <button
                    key={hit.sku}
                    type="button"
                    className="btn"
                    style={{ display: "flex", width: "100%", marginBottom: 4, textAlign: "left" }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void chooseProduct(hit)}
                  >
                    <b>{hit.sku}</b> <span className="mut">{hit.name || "—"}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {sku ? <div className="f"><label>Terpilih</label><div><b>{sku}</b> <span className="mut">{productName}</span></div></div> : null}
          {sku ? <button type="button" className="btn" onClick={() => { setSku(""); setProductName(""); setHistoryNote(""); setHistoryWarnings([]); setFeeSources([]); setProductData(null); setProductNotes([]); setForm((current) => ({ ...current, source: "manual" })); }}>Lepas produk</button> : null}
        </div>
        <div className="filters mt">
          <div className="f">
            <label>Sumber data</label>
            <div className="seg">
              {(["product", "history", "manual"] as CalculatorSource[]).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={form.source === option ? "on" : ""}
                  disabled={historyBusy || (option !== "manual" && !sku)}
                  title={option === "product" ? "HPP master, SRP dan harga per channel dari Price List, biaya platform dari kategori produk" : option === "history" ? "Harga, diskon, marketing, dan biaya dari penjualan 3 bulan kalender penuh terakhir" : "Ketik semua angka sendiri, misalnya untuk produk baru"}
                  onClick={() => chooseSource(option)}
                >
                  {SOURCE_LABEL[option]}
                </button>
              ))}
            </div>
          </div>
          {productData ? <div className="f"><label>Kategori</label><div>{productData.categoryName || <span className="mut">Belum ada kategori</span>}</div></div> : null}
        </div>
        <p className="small mut mt">Data produk dipakai bila produk sudah punya kategori: HPP dari master, SRP dan harga Website, POS, Internal, Offline dari Price List, biaya platform dari kategori. Tanpa kategori, Calculator memakai Histori 3 bulan. Isi manual untuk produk baru.</p>
        {productNotes.map((note) => <div key={note} className="warnbox mt">{note}</div>)}
        {historyNote ? <div className="small mut mt">{historyNote}</div> : null}
        {historyWarnings.map((warning) => <div key={warning} className="badbox mt">{warning}</div>)}
        {feeSources.length ? <div className="small mut mt">{feeSources.map((row) => `${row.channel}: ${formatHistoryMonth(row.month || "")}, cakupan ${row.coverage == null ? "—" : `${Math.round(row.coverage * 1000) / 10}%`}`).join(" · ")}</div> : null}
      </section>

      <section className="card">
        <h3>Asumsi per unit</h3>
        <div className="filters">
          <div className="f"><label htmlFor="calc-hpp">Perkiraan HPP inkl. PPN</label><input id="calc-hpp" type="number" min="0" step="1" value={form.hpp} onChange={(event) => setForm({ ...form, hpp: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-price">Perkiraan harga jual (SRP)</label><input id="calc-price" type="number" min="0" step="1" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} /></div>
          <div className="f">
            <label htmlFor="calc-mkt">{form.marketingMode === "percent" ? "Marketing (% dari nilai penjualan)" : "Marketing (Rp per unit)"}</label>
            <div className="seg">
              <button type="button" className={form.marketingMode === "percent" ? "on" : ""} onClick={() => setForm({ ...form, marketingMode: "percent" })}>%</button>
              <button type="button" className={form.marketingMode === "nominal" ? "on" : ""} onClick={() => setForm({ ...form, marketingMode: "nominal" })}>Rp</button>
            </div>
            <input id="calc-mkt" type="number" min="0" step="0.01" value={form.marketing} onChange={(event) => setForm({ ...form, marketing: event.target.value })} />
          </div>
          <div className="f">
            <label htmlFor="calc-disc">Diskon penjual</label>
            <div className="seg">
              <button type="button" className={form.discountMode === "percent" ? "on" : ""} onClick={() => setForm({ ...form, discountMode: "percent" })}>%</button>
              <button type="button" className={form.discountMode === "nominal" ? "on" : ""} onClick={() => setForm({ ...form, discountMode: "nominal" })}>Rp</button>
            </div>
            <input id="calc-disc" type="number" min="0" step="0.01" value={form.discount} onChange={(event) => setForm({ ...form, discount: event.target.value })} />
          </div>
          <div className="f"><label htmlFor="calc-aff">Komisi afiliasi (%)</label><input id="calc-aff" type="number" min="0" step="0.01" value={form.affiliate} onChange={(event) => setForm({ ...form, affiliate: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-pack">Biaya packing (Rp per pesanan)</label><input id="calc-pack" type="number" min="0" step="1" value={form.packing} onChange={(event) => setForm({ ...form, packing: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-target">Target margin (%)</label><input id="calc-target" type="number" step="0.1" value={form.target} onChange={(event) => setForm({ ...form, target: event.target.value })} /></div>
        </div>
        <p className="small mut mt">Biaya packing tetap per pesanan, seperti biaya tetap platform. Tidak dikali jumlah unit, dan mengurangi profit penjual.</p>
        {percentWarnings.map((warning) => <div key={warning} className="badbox mt" role="alert">{warning}</div>)}
      </section>

      <section className="card">
        <div className="th3">
          <b>Biaya platform per channel</b>
          <span className="sp" style={{ flex: 1 }} />
          {productData?.categoryId ? <button type="button" className="btn" title={"Isi biaya dari kategori " + (productData.categoryName ?? "")} onClick={() => setForm((current) => ({ ...current, channels: withFees(current.channels, productData.fees) }))}>Pakai biaya kategori</button> : null}
          <button type="button" className="btn" disabled={!sharedFees} title="Isi biaya dari biaya default (dipakai kategori yang belum punya biaya khusus)" onClick={() => sharedFees && setForm((current) => ({ ...current, channels: withFees(current.channels, sharedFees) }))}>Pakai biaya default</button>
          {canEditFees ? <ActionButton className="btn" title="Simpan tabel ini sebagai biaya default. Biaya khusus kategori diatur di menu Kategori." onClick={saveSharedFees}>Simpan sebagai biaya default</ActionButton> : null}
          <button type="button" className="btn" title="Harga Website, POS, Internal, dan Offline = perkiraan harga jual (SRP) dikurangi diskon channel di Price List. Marketplace = SRP." onClick={priceListChannels}>Harga channel dari price list</button>
          <button type="button" className="btn" title="Semua channel memakai perkiraan harga jual" onClick={clearChannelPrices}>Satu harga untuk semua</button>
          <ActionButton className="btn" disabled={!sku || historyBusy} title={sku ? "Timpa tabel dari settlement 3 bulan terakhir" : "Pilih produk dulu"} onClick={() => applyHistory("fees", sku)}>Isi dari data histori</ActionButton>
        </div>
        {sharedMissing ? <div className="warnbox mt">Tabel biaya bersama belum dibuat di database (supabase/migrations/0034_aj30_channel_fees_category_margin.sql). Biaya awal semua channel 0 dan tombol simpan bersama belum bisa dipakai.</div> : null}
        {sharedFeeError ? <div className="badbox mt" role="alert">{sharedFeeError} <button type="button" className="btn sm" onClick={() => setSharedFeeAttempt((attempt) => attempt + 1)}>Coba lagi</button></div> : null}
        <p className="small mut">Harga jual per channel: kosong berarti memakai perkiraan harga jual (SRP). Tombol Harga channel dari price list mengisi Website, POS, Internal, Offline Tier 1, Offline Tier 2, dan Offline Distributor dari diskon di Price List (Website {formatNumber(listSettings.discounts.website, 2)}%, POS {formatNumber(listSettings.discounts.pos, 2)}%, {OFFLINE_PRICE_CHANNELS.map((id) => channelLabel(id) + " " + formatNumber(listSettings.discounts[id], 2) + "%").join(", ")}). Internal dan Offline tanpa biaya platform kecuali Anda mengisinya. POS dan Website dipakai untuk penjualan di luar marketplace; isi potongan biaya pembayarannya di kolom Pembayaran. Biaya default yang disimpan di sini dipakai kategori yang belum punya biaya khusus (menu Kategori). Persen biaya dihitung dari nilai penjualan. Tetap adalah rupiah sekali per pesanan, termasuk ongkir yang ditanggung penjual. Histori mengisi harga jual, diskon, dan marketing masing-masing dari bulan dengan nilai tertinggi dalam 3 bulan kalender penuh sebelum bulan berjalan. Catatan di atas menyebut bulan tiap isian, misalnya Harga: Okt, Diskon: Nov, Marketing: Sep. Biaya platform memakai bulan settlement terbaru dalam jendela itu yang menutupi minimal setengah pesanan, bukan bulan dengan fee tertinggi. Bulan tanpa settlement tidak menimpa angka yang sudah ada. Pajak dan iklan GMV Max tidak masuk.</p>
        <TableShell loading={historyBusy}>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th className="n">Harga jual (Rp)</th>
                  <th className="n">Admin %</th>
                  <th className="n">Pembayaran %</th>
                  <th className="n">Layanan/program %</th>
                  <th className="n">Tetap / pesanan (Rp)</th>
                </tr>
              </thead>
              <tbody>
                {form.channels.map((row, index) => (
                  <tr key={row.channel}>
                    <td data-label="Channel">{row.channel}</td>
                    <td className="n" data-label="Harga jual"><input aria-label={"Harga jual " + row.channel} type="number" min="0" step="1" placeholder={form.price || "SRP"} value={row.price} onChange={(event) => patchChannel(index, { price: event.target.value })} style={{ width: 120 }} /></td>
                    <td className="n" data-label="Admin %"><input aria-label={`Admin ${row.channel}`} type="number" min="0" step="0.01" value={row.admin} onChange={(event) => patchChannel(index, { admin: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Pembayaran %"><input aria-label={`Pembayaran ${row.channel}`} type="number" min="0" step="0.01" value={row.payment} onChange={(event) => patchChannel(index, { payment: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Layanan %"><input aria-label={`Layanan ${row.channel}`} type="number" min="0" step="0.01" value={row.service} onChange={(event) => patchChannel(index, { service: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Tetap per pesanan"><input aria-label={`Tetap ${row.channel}`} type="number" min="0" step="1" value={row.fixed} onChange={(event) => patchChannel(index, { fixed: event.target.value })} style={{ width: 120 }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TableShell>
      </section>

      <section className="card">
        <h3>Perkiraan profit per channel <small>target margin {formatNumber(model.targetMarginPct, 2)}%</small></h3>
        <p className="small mut">Angka ini memakai rumus yang sama dengan Simulasi lengkap. <span title={REVENUE_HINT}>{REVENUE_HINT}</span></p>
        {percentWarnings.map((warning) => <div key={warning} className="badbox mt" role="alert">{warning}</div>)}
        <div className="filters mt">
          <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
            <input id="calc-ignore-voucher" type="checkbox" checked={form.ignoreVoucher} onChange={(event) => setForm({ ...form, ignoreVoucher: event.target.checked })} /> Abaikan co funded voucher
          </label>
          <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
            <input id="calc-exclude-ppn" type="checkbox" checked={form.excludePpn} onChange={(event) => setForm({ ...form, excludePpn: event.target.checked })} /> Exclude PPN
          </label>
        </div>
        {form.ignoreVoucher ? <p className="small mut">Voucher co-funded diabaikan: simulasi berjalan seolah tidak ada voucher (diskon pembeli, bagian penjual, dan bagian platform semuanya 0). Isian di bagian Voucher co-funded tetap tersimpan.</p> : null}
        {form.excludePpn ? <p className="small mut">Exclude PPN aktif, aturan sama dengan Dashboard: revenue dibagi 1,11 dan HPP tanpa PPN (HPP inkl. PPN dibagi 1,11). Biaya platform, packing, marketing, dan afiliasi tidak dibagi 1,11. Harga impas dihitung dengan aturan yang sama.</p> : null}
        <TableShell>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Status</th>
                  <th>Voucher</th>
                  <th className="n">Harga jual</th>
                  <th className="n">{form.excludePpn ? "Nilai penjualan (tanpa PPN)" : "Nilai penjualan"}</th>
                  <th className="n">Laba / unit</th>
                  <th className="n" title={REVENUE_HINT}>% dari revenue</th>
                  <th className="n">Laba total</th>
                  <th className="n">Harga impas</th>
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((row) => (
                  <tr key={row.channel}>
                    <td data-label="Channel">{row.channel}</td>
                    <td data-label="Status"><span className="pill" style={{ background: row.feasible ? "var(--okb)" : "var(--badb)", color: row.feasible ? "var(--ok)" : "var(--bad)" }}>{row.verdict}</span></td>
                    <td data-label="Voucher"><VoucherPill applies={row.voucherApplies} ignored={row.voucherIgnored} /></td>
                    <td className="n" data-label="Harga jual">{rp(row.sellingPrice)}</td>
                    <td className="n" data-label="Nilai penjualan">{rp(row.excludePpn ? row.revenueBasis : row.nilaiPenjualan)}</td>
                    <td className={`n ${moneyClass(row.profitPerUnit)}`} data-label="Laba / unit">{rp(row.profitPerUnit)}</td>
                    <td className={`n ${row.marginPct == null ? "" : moneyClass(row.marginPct)}`} data-label="% dari revenue" title={REVENUE_HINT}>{row.marginPct == null ? "—" : `${formatNumber(row.marginPct, 2)}%`}</td>
                    <td className={`n ${moneyClass(row.totalProfit)}`} data-label="Laba total">{rp(row.totalProfit)}</td>
                    <td className="n" data-label="Harga impas">{row.breakEvenPrice == null ? "Tidak tercapai" : rp(row.breakEvenPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={paged.page} pageSize={paged.pageSize} total={paged.total} shown={paged.shown.length} onPage={paged.setPage} onPageSize={paged.setPageSize} />
        </TableShell>
      </section>

      <section className="card">
        <h3>Voucher co-funded <small>bagian penjual dihitung sebagai biaya</small></h3>
        <div className="filters">
          <div className="f">
            <label htmlFor="calc-voucher">Diskon pembeli</label>
            <div className="seg">
              <button type="button" className={form.voucherMode === "percent" ? "on" : ""} onClick={() => setForm({ ...form, voucherMode: "percent" })}>%</button>
              <button type="button" className={form.voucherMode === "nominal" ? "on" : ""} onClick={() => setForm({ ...form, voucherMode: "nominal" })}>Rp</button>
            </div>
            <input id="calc-voucher" type="number" min="0" step="0.01" value={form.voucher} onChange={(event) => setForm({ ...form, voucher: event.target.value })} />
          </div>
          <div className="f"><label htmlFor="calc-max">Maks. diskon (Rp)</label><input id="calc-max" type="number" min="0" step="1" placeholder="Tanpa batas" value={form.voucherMax} onChange={(event) => setForm({ ...form, voucherMax: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-min">Min. belanja setelah diskon (Rp)</label><input id="calc-min" type="number" min="0" step="1" placeholder="Tanpa minimum" value={form.voucherMin} onChange={(event) => setForm({ ...form, voucherMin: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-plat">Ditanggung platform (%)</label><input id="calc-plat" type="number" min="0" step="0.01" value={form.platformPct} onChange={(event) => setForm({ ...form, ...applyShare(form.sellerPct, event.target.value, "platform") })} /></div>
          <div className="f"><label htmlFor="calc-seller">Ditanggung penjual (%)</label><input id="calc-seller" type="number" min="0" step="0.01" value={form.sellerPct} onChange={(event) => setForm({ ...form, ...applyShare(form.platformPct, event.target.value, "seller") })} /></div>
        </div>
        {shareSum <= 0 ? <div className="badbox mt">Bagian platform dan penjual masih 0%. Voucher tidak dibebankan ke siapa pun sampai jumlahnya diisi.</div> : null}
        {shareSum > 0 && Math.abs(shareSum - 100) > 0.001 ? <div className="badbox mt">Jumlah bagian {formatNumber(shareSum, 2)}%, belum 100%. Perhitungan menskalakan keduanya: penjual {formatNumber(parseNum(form.sellerPct) / shareSum * 100, 2)}%, platform {formatNumber(parseNum(form.platformPct) / shareSum * 100, 2)}%.</div> : null}
        <p className="small mut mt">Diskon voucher dihitung sekali per pesanan dari nilai pembelian, lalu dipotong maks. diskon. Pembeli mendapat diskon penuh. Penjual hanya menanggung persentase “Ditanggung penjual”.</p>
      </section>

      <section className="card">
        <h3>Jumlah unit <small>memengaruhi syarat voucher co-funded</small></h3>
        <p className="small mut">Voucher berlaku bila (harga jual − diskon jual) × jumlah unit ≥ min. belanja setelah diskon. Biaya packing dan biaya tetap platform dikenakan sekali untuk pesanan ini.</p>
        <div className="filters">
          <div className="f"><label htmlFor="calc-qty">Jumlah unit</label><input id="calc-qty" type="number" min="0" step="1" placeholder="1" value={form.qty} onChange={(event) => setForm({ ...form, qty: event.target.value })} /></div>
        </div>
      </section>

      <section className="card">
        <h3>Simulasi lengkap per Channel</h3>
        <p className="small mut" title={REVENUE_HINT}>{REVENUE_HINT} Laba per unit = profit pesanan / jumlah unit.</p>
        <div className="grid mt">
          {results.map((row) => <Breakdown key={row.channel} row={row} />)}
        </div>
      </section>
    </div>
  );
}

function VoucherPill({ applies, ignored = false }: { applies: boolean; ignored?: boolean }) {
  if (ignored) return <span className="pill p-warn">Voucher diabaikan</span>;
  return (
    <span className="pill" style={{ background: applies ? "var(--okb)" : "var(--badb)", color: applies ? "var(--ok)" : "var(--bad)" }}>
      {applies ? "Voucher berlaku" : "Voucher tidak berlaku"}
    </span>
  );
}

function MoneyLine({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "2px 0" }}>
      <span className="mut">{label}</span>
      <span className={tone || ""}>{value}</span>
    </div>
  );
}

function Breakdown({ row }: { row: ChannelSimulation }) {
  return (
    <div className="card" style={{ padding: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <b>{row.channel}</b>
        <VoucherPill applies={row.voucherApplies} ignored={row.voucherIgnored} />
      </div>
      <div className="small" style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
        <div>
          <b>Sisi pembeli</b>
          <MoneyLine label="Harga jual / unit" value={rp(row.sellingPrice)} />
          <MoneyLine label="Diskon jual / unit" value={formatDeduction(row.sellerDiscount)} />
          <MoneyLine label="Harga setelah diskon / unit" value={rp(row.priceAfterDiscount)} />
          <MoneyLine label="Jumlah unit" value={formatNumber(row.quantity, 0)} />
          <MoneyLine label="Nilai pembelian" value={rp(row.purchaseValue)} />
          <MoneyLine label="Diskon voucher co-funded" value={formatDeduction(row.voucherDiscount)} />
          <MoneyLine label="Yang dibayar pembeli" value={rp(row.buyerPays)} tone="up" />
        </div>
        <div>
          <b>Sisi penjual</b>
          <p className="mut">Persen biaya platform, marketing, dan afiliasi dihitung dari nilai penjualan setelah diskon voucher penuh. Subsidi voucher platform tidak mengurangi profit. Jumlah di bawah mulai dari nilai penjualan sebelum voucher.{row.excludePpn ? " Exclude PPN aktif: PPN dikeluarkan dari nilai penjualan setelah bagian voucher penjual, dan HPP tanpa PPN. Biaya tidak dibagi 1,11." : ""}</p>
          {sellerSimulationLines(row).map((line) => <MoneyLine key={line.label} label={line.label} value={line.value} tone={line.tone} />)}
        </div>
      </div>
    </div>
  );
}
