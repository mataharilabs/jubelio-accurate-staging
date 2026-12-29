import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { isBundlePending, isMappingPending } from "@/lib/domain/phase3";
import { buildGeoPairs, countPendingGeo } from "@/lib/region/pairs";
import { fail, requireSession } from "@/lib/http";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import { createClient } from "@supabase/supabase-js";
import { listProducts } from "@/lib/products/service";

export const maxDuration = 60;

const BADGE_MS = 60_000;
let badgeCache: { at: number; body: { channel: number; geo: number; bundle: number; hpp: number; orders: number } } | null = null;

export async function GET() {
  try {
    await requireSession();
    const now = Date.now();
    if (badgeCache && now - badgeCache.at < BADGE_MS) return NextResponse.json(badgeCache.body);
    const store = await getStore();
    let channel = 0;
    let geo = 0;
    let bundle = 0;
    let hpp = 0;
    if (supabaseConfigured()) {
      const sb = createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
      const rpc = await sb.rpc("pending_badge_counts");
      if (!rpc.error && rpc.data && typeof rpc.data === "object") {
        const raw = rpc.data as { channel?: number; geo?: number; hpp?: number; bundleAuto?: number; bundlePending?: number };
        channel = Number(raw.channel ?? 0);
        geo = Number(raw.geo ?? 0);
        hpp = Number(raw.hpp ?? 0);
        bundle = Number(raw.bundleAuto ?? 0) + Number(raw.bundlePending ?? 0);
      }
    }
    if (!channel && !geo && !bundle && !hpp) {
      const [channels, provinces, cities, weights, reviews, components, placeholders] = await Promise.all([
        store.listChannelMaps(),
        store.listProvinceMaps(),
        store.listCityMaps(),
        store.listWeights(),
        store.listReviews(),
        store.listBundleComponents().catch(() => []),
        store.listBundlePlaceholders().catch(() => []),
      ]);
      const autoBundles = new Set(components.filter((row) => row.needsReview).map((row) => row.bundleSku)).size;
      const knownBundles = new Set(components.map((row) => row.bundleSku));
      const missingBundles = placeholders.filter((row) => !knownBundles.has(row.bundleSku)).length;
      channel = channels.filter((row) => isMappingPending(row)).length;
      geo = countPendingGeo(buildGeoPairs({ provinces, cities, reviews }));
      bundle = missingBundles + autoBundles + weights.filter((row) => isBundlePending(row)).length;
      try {
        const products = await listProducts({ active: "active" });
        hpp = products.filter((row) => row.hpp == null).length;
      } catch {
        hpp = 0;
      }
    }
    let orders = 0;
    try {
      orders = await store.countSyncQueue();
    } catch {
      orders = 0;
    }
    const body = { channel, geo, bundle, hpp, orders };
    badgeCache = { at: now, body };
    return NextResponse.json(body);
  } catch (error) {
    return fail(error);
  }
}
