import { recentDays } from "@/lib/jubelio/adapter";
import { RECHECK_END_OFFSET, RECHECK_START_OFFSET, RECHECK_TRIGGER } from "@/lib/jubelio/schedule";

/**
 * AJ-35: status re-check for older orders (read only on Jubelio).
 * Daily (H-1..H-3) and weekly (H-4..H-28) pulls only read recent transaction days, so a cancel or retur
 * on an older order never reached the app. The weekly cron also queues one re-check job for
 * H-29..H-60 behind the weekly job. It lists those days and reads detail only for orders that the web
 * has and that are not cancel/retur yet, and only when the list status differs from the web status
 * (or the list has no status). Changed orders are imported the normal way, so a new CANCELED/RETURNED
 * version refreshes Tgl Updated and enters the Sinkron queue.
 */
export type RecheckListRow = {
  salesorder_id: number;
  transaction_date: string;
  salesorder_no?: string | null;
  internal_status?: string | null;
  status?: string | null;
};

export function recheckDays(today: string): string[] {
  return recentDays(today, RECHECK_START_OFFSET, RECHECK_END_OFFSET);
}

export function isRecheckJob(job: { trigger: string }): boolean {
  return job.trigger === RECHECK_TRIGGER;
}

export function isTerminalStatus(status: string | null | undefined): boolean {
  const value = (status ?? "").trim().toUpperCase();
  return value === "CANCELED" || value === "CANCELLED" || value === "CANCEL" || value === "RETURNED";
}

/**
 * salesorder_id values that need a detail read in a re-check job.
 * Skips orders the web does not have, orders already cancel/retur, and orders whose list status
 * equals the web status. A row without salesorder_no is kept (it cannot be matched).
 */
export function recheckIds(rows: RecheckListRow[], current: Map<string, string>): number[] {
  const ids: number[] = [];
  for (const row of rows) {
    const no = (row.salesorder_no ?? "").trim();
    if (!no) {
      ids.push(row.salesorder_id);
      continue;
    }
    const known = current.get(no);
    if (known === undefined) continue;
    if (isTerminalStatus(known)) continue;
    const listed = (row.internal_status ?? row.status ?? "").trim().toUpperCase();
    if (listed && listed === known.trim().toUpperCase()) continue;
    ids.push(row.salesorder_id);
  }
  return ids;
}
