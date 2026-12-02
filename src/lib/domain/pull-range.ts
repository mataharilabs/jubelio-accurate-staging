/** Jubelio pull accepts at most this many days per request (eachDay stops at 62). */
export const PULL_WINDOW_DAYS = 62;

export function chunkDateRange(from: string, to: string, size = PULL_WINDOW_DAYS): { from: string; to: string }[] {
  const start = parseDay(from);
  const end = parseDay(to);
  const span = Math.min(Math.max(Math.floor(size) || PULL_WINDOW_DAYS, 1), PULL_WINDOW_DAYS);
  if (start == null || end == null || start > end) return [];
  const windows: { from: string; to: string }[] = [];
  let cursor = start;
  while (cursor <= end) {
    const windowEnd = Math.min(end, cursor + (span - 1) * 86400000);
    windows.push({ from: formatDay(cursor), to: formatDay(windowEnd) });
    cursor = windowEnd + 86400000;
  }
  return windows;
}

export function formatDayRange(first: string | null, last: string | null): string {
  const start = dayLabel(first);
  const end = dayLabel(last);
  if (start === "—" && end === "—") return "—";
  if (start !== "—" && end !== "—" && first?.slice(0, 10) !== last?.slice(0, 10)) return `${start}–${end}`;
  return start !== "—" ? start : end;
}

function dayLabel(value: string | null): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return `${Number(match[3])}/${Number(match[2])}/${match[1]}`;
}

function parseDay(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const check = new Date(time);
  if (check.getUTCFullYear() !== Number(match[1]) || check.getUTCMonth() !== Number(match[2]) - 1 || check.getUTCDate() !== Number(match[3])) return null;
  return time;
}

function formatDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
