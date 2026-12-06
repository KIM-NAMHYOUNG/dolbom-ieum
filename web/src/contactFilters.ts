import type { CallHistoryRow } from "./phone-api";
import type { CallFilter } from "./route";

type ContactCategory = Exclude<CallFilter, "all">;

const categories: Record<CallHistoryRow["state"], ContactCategory> = {
  scheduled: "scheduled",
  queued: "active",
  ringing: "active",
  in_progress: "active",
  completed: "finished",
  escalated: "finished",
  stopped: "missed",
  no_answer: "missed",
  cancelled: "cancelled",
};

const seoulCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
});

export function contactCategory(state: CallHistoryRow["state"]): ContactCategory {
  return categories[state];
}

export function seoulDay(value: string | Date | null): string | null {
  if (value === null) return null;
  const instant = typeof value === "string" ? new Date(value) : value;
  return Number.isFinite(instant.getTime()) ? seoulCalendar.format(instant) : null;
}

export function validDay(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export function matchesContact(
  row: Pick<CallHistoryRow, "state" | "occurred_at">, filter: CallFilter, day: string | null,
): boolean {
  return (filter === "all" || contactCategory(row.state) === filter) && (day === null || seoulDay(row.occurred_at) === day);
}
