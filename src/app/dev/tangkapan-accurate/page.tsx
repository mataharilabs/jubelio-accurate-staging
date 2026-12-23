import { notFound } from "next/navigation";
import type { ShotScreen } from "@/components/accurate-store/shot-frame";

export const dynamic = "force-dynamic";

const SCREENS = ["dashboard", "pesanan", "sync", "sync-job", "sync-log", "produk"] as const;

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ layar?: string | string[] }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const raw = Array.isArray(params.layar) ? params.layar[0] : params.layar;
  const screen: ShotScreen = SCREENS.includes(raw as ShotScreen) ? raw as ShotScreen : "dashboard";
  const { ShotFrame } = await import("@/components/accurate-store/shot-frame");
  return <ShotFrame screen={screen} />;
}
