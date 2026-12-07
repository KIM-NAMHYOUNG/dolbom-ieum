import { callResultLabel } from "./callInbox";
import type { CallHistoryRow } from "./phone-api";

export const channels = { web: "웹 안부 전화", demo: "모의 통화", checkin: "글 안부", visit: "대면 면담" };

export function contactStatus(row: CallHistoryRow) {
  if (row.state === "in_progress") return row.channel === "visit" ? "면담 중" : row.channel === "checkin" ? "대화 중" : "통화 중";
  if (row.state === "no_answer" && row.channel === "web" && !row.session_id) return "부재중";
  if (row.state === "scheduled") return "예약";
  return callResultLabel(row.state);
}

export function bookingLink(clientId: string | null) {
  const params = new URLSearchParams({ view: "booking" });
  if (clientId) params.set("client", clientId);
  return "#/call?" + params;
}
