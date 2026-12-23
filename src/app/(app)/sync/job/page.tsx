import { SyncJobsListView } from "@/components/sync-jobs-list-view";
import { requirePagePermission } from "@/lib/auth/page-permission";

export default async function Page() {
  const access = await requirePagePermission("sync.view");
  if (!access.ok) return <div className="warnbox">{access.message}</div>;
  return <SyncJobsListView />;
}
