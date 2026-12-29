import { NextResponse } from "next/server";
import { getStore, type DataStore } from "@/lib/db";
import type { BundleAffectedOrders } from "@/lib/db/types";
import { bundlesFromLegacyWeights, groupBundles, weightTotalError, type WeightPart } from "@/lib/domain/bundle-weight";
import { openBobotReviewsWithoutComponents, resolveBundleBobotReviews } from "@/lib/domain/bundle-reviews";
import { readBundleWeightWorkbook, selectLegacyBundles } from "@/lib/domain/bundle-workbook";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";
import { createMissingBundleWeights } from "@/lib/jubelio/auto-weights";
import { listProducts } from "@/lib/products/service";

const EMPTY_AFFECTED: BundleAffectedOrders = { orders: 0, firstDay: null, lastDay: null };

export async function GET(request: Request) {
  try {
    await requirePermission("weights.manage");
    const url = new URL(request.url);
    const store = await getStore();
    const allPeriod = url.searchParams.get("period") === "all";
    const range = allPeriod ? undefined : { from: url.searchParams.get("from"), to: url.searchParams.get("to") };
    const [components, reviews, placeholders] = await Promise.all([
      store.listBundleComponents().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "";
        if (/0011_product_names_bundle_weights/i.test(message)) return [];
        throw error;
      }),
      store.listReviews(),
      store.listBundlePlaceholders(range).catch(() => []),
    ]);
    const bundles = groupBundles(components);
    const known = new Set(bundles.map((row) => row.bundleSku));
    const openPlaceholders = placeholders.filter((row) => !known.has(row.bundleSku));
    const filter = url.searchParams.get("filter") ?? "";
    const shown = [
      ...bundles.map((row) => ({ ...row, placeholder: false, orders: 0, firstDay: null as string | null, lastDay: null as string | null, suggest: [] as string[] })),
      ...openPlaceholders.map((item) => ({
        bundleSku: item.bundleSku, confirmedAt: null, updatedAt: null, needsReview: false, weightBasis: null, components: [],
        placeholder: true, orders: item.orders, firstDay: item.firstDay, lastDay: item.lastDay, suggest: item.componentSkus,
      })),
    ].sort((a, b) => a.bundleSku.localeCompare(b.bundleSku, "id")).filter((row) => {
      if (filter === "semua" || !filter) return true;
      if (filter === "cek") return row.needsReview;
      if (filter === "belum") return !row.needsReview && (row.placeholder || row.confirmedAt == null);
      return !row.placeholder && row.confirmedAt != null && !row.needsReview;
    });
    const paged = url.searchParams.has("page") || url.searchParams.has("pageSize") || url.searchParams.has("limit");
    const page = Math.max(0, Number(url.searchParams.get("page") ?? 0) || 0);
    const pageSize = Math.max(1, Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? 25) || 25);
    const pageRows = paged ? shown.slice(page * pageSize, page * pageSize + pageSize) : shown;
    const pageSkus = new Set(pageRows.map((row) => row.bundleSku));
    return NextResponse.json({
      bundles: pageRows.filter((row) => !row.placeholder).map((row) => bundles.find((item) => item.bundleSku === row.bundleSku)).filter(Boolean),
      rows: pageRows,
      total: shown.length,
      page,
      pageSize,
      autoCount: bundles.filter((row) => row.needsReview).length,
      pendingCount: openPlaceholders.length + bundles.filter((row) => row.confirmedAt == null && !row.needsReview).length,
      reviews: openBobotReviewsWithoutComponents(reviews, known),
      placeholders: pageRows.filter((row) => row.placeholder).map((row) => openPlaceholders.find((item) => item.bundleSku === row.bundleSku)).filter(Boolean),
      pageSkus: [...pageSkus],
    });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePermission("weights.manage");
    const store = await getStore();
    const type = request.headers.get("content-type") ?? "";
    if (type.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new AppError("Pilih berkas bobot.");
      const parsed = readBundleWeightWorkbook(Buffer.from(await file.arrayBuffer()));
      if (parsed.format === "legacy") {
        const replace = form.get("replace") === "1";
        const count = await store.upsertWeights(parsed.rows, replace);
        const products = await listProducts({ active: "all" }).catch(() => []);
        const legacy = bundlesFromLegacyWeights(parsed.rows, products.map((row) => row.sku));
        const existing = new Set((await store.listBundleComponents()).map((row) => row.bundleSku));
        const selected = selectLegacyBundles(legacy, existing);
        const outcome = await saveBundles(store, selected.save);
        const reviewWarnings = [...outcome.reviewWarnings, ...await closeSavedReviews(store, selected.skippedSkus)];
        return NextResponse.json({ count, saved: outcome.saved, failed: outcome.failed, skipped: selected.skipped, affected: outcome.affected, reviewWarnings });
      }
      const outcome = await saveBundles(store, parsed.bundles);
      return NextResponse.json({
        saved: outcome.saved,
        failed: [...parsed.failed, ...outcome.failed],
        skipped: 0,
        affected: outcome.affected,
        reviewWarnings: outcome.reviewWarnings,
      });
    }
    const body = (await request.json()) as {
      id?: string;
      bundleKey?: string;
      bobot?: number;
      deleteId?: string;
      deleteBundle?: string;
      bundleSku?: string;
      ensureAuto?: boolean;
      components?: { sku: string; qty: number; weightPct: number }[];
    };
    if (body.ensureAuto) {
      const created = await createMissingBundleWeights();
      return NextResponse.json({ created: created.length, bundleSkus: created });
    }
    if (body.deleteBundle) {
      await store.deleteBundle(body.deleteBundle);
      return NextResponse.json({ ok: true });
    }
    if (body.deleteId) {
      await store.deleteWeight(body.deleteId);
      return NextResponse.json({ ok: true });
    }
    if (body.bundleSku || body.components) {
      const components = (body.components ?? []).map((row) => ({
        sku: row.sku.trim(),
        qty: Number(row.qty),
        weightPct: Number(row.weightPct),
      }));
      const error = weightTotalError(components);
      if (!body.bundleSku?.trim()) throw new AppError("SKU paket wajib diisi.");
      if (error) throw new AppError(error);
      const bundleSku = body.bundleSku.trim();
      await store.saveBundle(bundleSku, components);
      const reviewWarning = await closeBobotReviews(store, bundleSku);
      const affected = await store.bundleAffectedOrders([bundleSku]).catch(() => EMPTY_AFFECTED);
      return NextResponse.json({ ok: true, affected, reviewWarning });
    }
    if (body.id) {
      const weight = await store.updateWeight(body.id, { bundleKey: body.bundleKey, bobot: body.bobot });
      return NextResponse.json(weight);
    }
    if (!body.bundleKey || body.bobot == null) throw new AppError("Kunci dan bobot wajib diisi.");
    await store.upsertWeights([{ bundleKey: body.bundleKey, bobot: Number(body.bobot) }], false);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}

async function closeBobotReviews(store: DataStore, bundleSku: string): Promise<string | null> {
  try {
    await resolveBundleBobotReviews(store, bundleSku);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Gagal menutup review.";
  }
}

async function closeSavedReviews(store: DataStore, bundleSkus: string[]) {
  const warnings: { bundleSku: string; error: string }[] = [];
  for (const bundleSku of bundleSkus) {
    const error = await closeBobotReviews(store, bundleSku);
    if (error) warnings.push({ bundleSku, error });
  }
  return warnings;
}

async function saveBundles(store: DataStore, bundles: { bundleSku: string; components: WeightPart[] }[]) {
  const failed: { bundleSku: string; error: string }[] = [];
  const savedSkus: string[] = [];
  for (const bundle of bundles) {
    try {
      await store.saveBundle(bundle.bundleSku, bundle.components);
      savedSkus.push(bundle.bundleSku);
    } catch (error) {
      failed.push({ bundleSku: bundle.bundleSku, error: error instanceof Error ? error.message : "Gagal menyimpan." });
    }
  }
  const reviewWarnings = await closeSavedReviews(store, savedSkus);
  const affected = savedSkus.length
    ? await store.bundleAffectedOrders(savedSkus).catch(() => EMPTY_AFFECTED)
    : EMPTY_AFFECTED;
  return { saved: savedSkus.length, failed, affected, reviewWarnings };
}
