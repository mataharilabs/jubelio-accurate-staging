import { SyncView } from "@/components/sync-view";
import { requirePagePermission } from "@/lib/auth/page-permission";

export default async function Page() {
  const access = await requirePagePermission("sync.view");
  if (!access.ok) return <div className="warnbox">{access.message}</div>;
  return <SyncView />;
}
