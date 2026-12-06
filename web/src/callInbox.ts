import { seoulDay } from "./contactFilters.ts";
import type { CallHistoryRow } from "./phone-api";
import type { InterviewReviewRow } from "./session-review-api";

export type ReviewTone = "wait" | "draft" | "sos";

export interface StatusChip {
  tone: ReviewTone;
  label: string;
}

export interface RowStatus {
  chips: StatusChip[];
  text: string;
  dim: boolean;
}

const ACTIVE = new Set(["queued", "ringing", "in_progress", "scheduled"]);

const RESULT_LABELS: Record<CallHistoryRow["state"], string> = {
  completed: "완료",
  stopped: "중간 종료",
  escalated: "응급 안내 후 종료",
  no_answer: "무응답",
  cancelled: "취소",
  scheduled: "예정",
  queued: "연결 대기",
  ringing: "수신 중",
  in_progress: "진행 중",
};

const WEEKDAYS: Record<string, string> = {
  Sun: "일", Mon: "월", Tue: "화", Wed: "수", Thu: "목", Fri: "금", Sat: "토",
};

export function rowKey(row: Pick<CallHistoryRow, "call_id" | "session_id">) {
  return row.call_id ? `call-${row.call_id}` : `session-${row.session_id}`;
}

export function needsReview(row: Pick<CallHistoryRow, "review_status">) {
  return row.review_status === "pending" || row.review_status === "draft";
}

export function isRecord(row: Pick<CallHistoryRow, "session_id" | "review_status">) {
  return !!row.session_id && row.review_status != null;
}

function stamp(row: Pick<CallHistoryRow, "occurred_at">) {
  return row.occurred_at ? Date.parse(row.occurred_at) : Number.NaN;
}

function byTimeThenId(order: "asc" | "desc") {
  return (a: CallHistoryRow, b: CallHistoryRow) => {
    const at = stamp(a);
    const bt = stamp(b);
    const aMissing = Number.isNaN(at);
    const bMissing = Number.isNaN(bt);
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    if (at !== bt) return order === "asc" ? at - bt : bt - at;
    return order === "asc" ? rowKey(a).localeCompare(rowKey(b)) : rowKey(b).localeCompare(rowKey(a));
  };
}

interface PersonRecords {
  clientId: string;
  alias: string;
  count: number;
  days: Map<string | null, CallHistoryRow[]>;
}

export function groupRecordsByPerson(rows: CallHistoryRow[]): PersonRecords[] {
  const people = new Map<string, PersonRecords>();
  for (const row of [...rows].sort(byTimeThenId("desc"))) {
    let person = people.get(row.client_id);
    if (!person) {
      person = { clientId: row.client_id, alias: row.alias, count: 0, days: new Map() };
      people.set(row.client_id, person);
    }
    const day = seoulDay(row.occurred_at);
    const records = person.days.get(day);
    if (records) records.push(row);
    else person.days.set(day, [row]);
    person.count++;
  }
  return [...people.values()].sort((a, b) =>
    a.alias.localeCompare(b.alias, "ko") || a.clientId.localeCompare(b.clientId, "ko"));
}

/** 검토 필요: escalated first, then oldest. 이전 통화: newest first. */
export function groupCalls(rows: CallHistoryRow[]) {
  const needs = rows.filter(needsReview).sort((a, b) => {
    const escalated = Number(a.state !== "escalated") - Number(b.state !== "escalated");
    if (escalated !== 0) return escalated;
    return byTimeThenId("asc")(a, b);
  });
  const earlier = rows.filter(row => !needsReview(row)).sort(byTimeThenId("desc"));
  return { needs, earlier };
}

export function reviewAction(row: Pick<CallHistoryRow, "session_id" | "review_status">): "검토하기" | "기록 보기" | null {
  if (!isRecord(row)) return null;
  return needsReview(row) ? "검토하기" : "기록 보기";
}

export function rowStatus(row: CallHistoryRow): RowStatus {
  const chips: StatusChip[] = [];
  const parts: string[] = [];
  if (row.review_status === "pending") chips.push({ tone: "wait", label: "검토 대기" });
  else if (row.review_status === "draft") chips.push({ tone: "draft", label: "초안 저장" });
  else if (row.review_status === "approved") parts.push("승인 완료");

  if (row.state === "escalated") chips.push({ tone: "sos", label: "응급 안내 후 종료" });
  else if (row.state === "completed") parts.push("통화 완료");
  else if (row.state === "stopped") parts.push("중간 종료");
  else if (row.state === "no_answer") parts.push("무응답");
  else if (row.state === "cancelled") parts.push("취소");
  else if (row.state === "scheduled") parts.push("예정");
  else if (row.state === "queued") parts.push("연결 대기");
  else if (row.state === "ringing") parts.push("수신 중");
  else parts.push("진행 중");

  const dim = !row.session_id && !ACTIVE.has(row.state);
  if (dim) parts.push("면담 없음");
  return { chips, text: parts.join(" · "), dim };
}

export function callResultLabel(state: CallHistoryRow["state"]) {
  return RESULT_LABELS[state];
}

export function reviewCell(status: CallHistoryRow["review_status"]): { tone: "wait" | "draft" | "text"; text: string } {
  if (status === "pending") return { tone: "wait", text: "검토 대기" };
  if (status === "draft") return { tone: "draft", text: "초안 저장" };
  if (status === "approved") return { tone: "text", text: "승인 완료" };
  return { tone: "text", text: "—" };
}

export function evidenceMark(row: Pick<InterviewReviewRow, "question" | "answer">) {
  if (!row.answer) return row.question ? "질문만 있음" : "발화 없음";
  return row.question ? "발화 2개" : "발화 1개";
}

export function checklistCaption(total: number, missing: number) {
  if (total === 0) return "정리된 면담 항목이 없어요.";
  return `전체 ${total}개 항목 · 기록됨 ${total - missing}개 · 미기록 ${missing}개`;
}

interface SeoulParts { year: string; month: string; day: string; hour: string; minute: string; weekday: string }

function seoulParts(date: Date): SeoulParts {
  const bag: Partial<SeoulParts> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date)) {
    if (part.type === "year" || part.type === "month" || part.type === "day" || part.type === "hour" || part.type === "minute" || part.type === "weekday") {
      bag[part.type] = part.value;
    }
  }
  return bag as SeoulParts;
}

function dayKey(parts: Pick<SeoulParts, "year" | "month" | "day">) {
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function previousDayKey(parts: SeoulParts) {
  const utc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const prev = new Date(utc - 24 * 60 * 60 * 1000);
  const month = String(prev.getUTCMonth() + 1).padStart(2, "0");
  const day = String(prev.getUTCDate()).padStart(2, "0");
  return `${prev.getUTCFullYear()}-${month}-${day}`;
}

function clockLabel(parts: SeoulParts) {
  const hour = Number(parts.hour) % 24;
  const meridiem = hour < 12 ? "오전" : "오후";
  const h12 = hour % 12 || 12;
  return `${meridiem} ${h12}:${parts.minute}`;
}

export function listWhen(iso: string | null, now: Date) {
  if (!iso) return "시각 미기록";
  const parts = seoulParts(new Date(iso));
  const today = seoulParts(now);
  const key = dayKey(parts);
  if (key === dayKey(today)) return clockLabel(parts);
  if (key === previousDayKey(today)) return "어제";
  const month = Number(parts.month);
  const day = Number(parts.day);
  if (parts.year === today.year) return `${month}월 ${day}일`;
  return `${parts.year}년 ${month}월 ${day}일`;
}

export function detailWhen(iso: string | null) {
  if (!iso) return "시각 미기록";
  const parts = seoulParts(new Date(iso));
  const weekday = WEEKDAYS[parts.weekday] ?? parts.weekday;
  return `${Number(parts.month)}월 ${Number(parts.day)}일 (${weekday}) ${clockLabel(parts)}`;
}

export function elapsedLabel(iso: string | null, now: Date) {
  if (!iso) return "—";
  const delta = now.getTime() - Date.parse(iso);
  if (delta < -60_000) return "예정";
  const minutes = Math.floor(Math.max(0, delta) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간`;
  return `${Math.floor(hours / 24)}일`;
}

export function utteranceStamp(at: string | null, startedAt: string | null, index: number) {
  if (!at) return `발화 ${index}번`;
  if (!startedAt) return detailWhen(at);
  const elapsed = Math.floor((Date.parse(at) - Date.parse(startedAt)) / 1000);
  if (elapsed < 0) return detailWhen(at);
  return [Math.floor(elapsed / 60), elapsed % 60].map(part => String(part).padStart(2, "0")).join(":");
}
