import { request } from "./api";
import type { SessionState, Turn } from "./api";

export interface InterviewReviewRow {
  id: string;
  label: string;
  summary: string;
  record_status: "recorded" | "unrecorded";
  question: Turn | null;
  answer: Turn | null;
  editable: boolean;
}

export interface InterviewReview {
  session_id: string;
  client_id: string;
  alias: string;
  started_at: string | null;
  session_state: SessionState;
  channel: "web" | "demo" | "visit" | null;
  status: "draft" | "approved";
  revision: string;
  note: string;
  approved_at: string | null;
  can_edit: boolean;
  read_only_reason: string | null;
  rows: InterviewReviewRow[];
  elder_questions: Turn[];
}

function invalid(): never { throw new Error("면담 검토 응답을 읽을 수 없습니다."); }
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
}
function str(value: unknown) { return typeof value === "string" ? value : invalid(); }
function bool(value: unknown) { return typeof value === "boolean" ? value : invalid(); }
function optionalString(value: unknown) { return value === null ? null : str(value); }
function timestamp(value: unknown) {
  return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value))) ? value : invalid();
}
function fromSet<const T extends string>(value: unknown, choices: readonly T[]): T {
  return choices.find(choice => choice === value) ?? invalid();
}
function turn(value: unknown, speaker: Turn["speaker"]): Turn | null {
  if (value === null) return null;
  const t = record(value);
  if (t.speaker !== speaker || typeof t.index !== "number" || !Number.isInteger(t.index)) invalid();
  return { index: t.index, speaker, at: timestamp(t.at), text: str(t.text) };
}
function row(value: unknown): InterviewReviewRow {
  const r = record(value);
  const answer = turn(r.answer, "elder");
  const summary = str(r.summary);
  const editable = bool(r.editable);
  // Older servers returned placeholder summaries and no per-item status.
  const recorded = r.record_status === undefined
    ? Boolean(answer?.text.trim() && summary.trim() && !["미기록", "확인 필요", "답변 미확인"].includes(summary.trim()))
    : fromSet(r.record_status, ["recorded", "unrecorded"]) === "recorded";
  return { id: str(r.id), label: str(r.label), summary: recorded ? summary : "미기록",
    editable: r.record_status === undefined ? editable && recorded : editable, record_status: recorded ? "recorded" : "unrecorded",
    question: turn(r.question, "ai"), answer };
}
function decodeReview(value: unknown, expectedId: string): InterviewReview {
  const data = record(value);
  if (data.session_id !== expectedId || !Array.isArray(data.rows)) invalid();
  const rows = data.rows.map(row);
  if (new Set(rows.map(item => item.id)).size !== rows.length) invalid();
  const asked = data.elder_questions ?? [];
  if (!Array.isArray(asked)) invalid();
  return {
    session_id: expectedId, client_id: str(data.client_id), alias: str(data.alias),
    started_at: timestamp(data.started_at), approved_at: timestamp(data.approved_at),
    session_state: fromSet(data.session_state, ["scheduled", "in_progress", "completed", "stopped", "escalated", "no_answer"]),
    channel: data.channel == null ? null : fromSet(data.channel, ["web", "demo", "visit"]),
    status: fromSet(data.status, ["draft", "approved"]), revision: str(data.revision), note: str(data.note),
    can_edit: bool(data.can_edit), read_only_reason: optionalString(data.read_only_reason ?? null), rows,
    elder_questions: asked.map(item => turn(item, "elder") ?? invalid()),
  };
}

const reviewPath = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/interview-review`;

export function getInterviewReview(sessionId: string, signal: AbortSignal) {
  return request({ path: reviewPath(sessionId), parse: v => decodeReview(v, sessionId), signal,
    useServerDetail: true, timeoutMs: 15_000 });
}

export function writeInterviewReview(
  review: InterviewReview, note: string, summaries: Record<string, string>, approve: boolean,
) {
  return request({
    path: reviewPath(review.session_id) + (approve ? "/approve" : ""), method: approve ? "POST" : "PUT",
    body: { revision: review.revision, note, summaries }, parse: v => decodeReview(v, review.session_id),
    timeoutMs: 15_000, useServerDetail: true,
    errorMessages: { 409: "다른 변경 사항이 있습니다. 최신 기록을 확인해 주세요.", 422: "기록 문구와 메모의 길이를 확인해 주세요." },
  });
}
