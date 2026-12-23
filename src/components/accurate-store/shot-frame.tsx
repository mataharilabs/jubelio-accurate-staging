"use client";

import { installShotFetch } from "@/components/accurate-store/fixtures";
import { DashboardView } from "@/components/dashboard-view";
import { OrdersView } from "@/components/orders-view";
import { ProductList } from "@/components/product-master";
import { Shell } from "@/components/shell";
import { SyncJobsListView } from "@/components/sync-jobs-list-view";
import { SyncLogListView } from "@/components/sync-log-list-view";
import { SyncView } from "@/components/sync-view";

const PATHS = {
  dashboard: "/",
  pesanan: "/pesanan",
  sync: "/sync",
  "sync-job": "/sync/job",
  "sync-log": "/sync/log",
  produk: "/produk/daftar",
} as const;

export type ShotScreen = keyof typeof PATHS;

export function ShotFrame({ screen }: { screen: ShotScreen }) {
  if (typeof window !== "undefined") installShotFetch();
  return (
    <Shell previewPath={PATHS[screen]}>
      {screen === "dashboard" ? <DashboardView /> : null}
      {screen === "pesanan" ? <OrdersView /> : null}
      {screen === "sync" ? <SyncView /> : null}
      {screen === "sync-job" ? <SyncJobsListView /> : null}
      {screen === "sync-log" ? <SyncLogListView /> : null}
      {screen === "produk" ? <ProductList /> : null}
    </Shell>
  );
}
