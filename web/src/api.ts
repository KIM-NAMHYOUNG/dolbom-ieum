export type SessionState = "scheduled" | "in_progress" | "completed" | "stopped" | "escalated" | "no_answer";
export type Severity = "urgent" | "warning" | "watch";
export type Certainty = "confirmed" | "inferred" | "unconfirmed";
export type Period = "today" | "since_last" | "earlier";
export interface UpcomingCheckin { client_id: string; alias: string; scheduled_for: string }
export interface QuestionBank {
  version: string; notice: string;
  sources: { id: string; title: string; publisher: string; year: number; url: string }[];
  questions: { id: string; domain: string; domain_label: string; item: string; label: string;
    text: string; period: string; answer_format: string; reference_kind: string;
    refs: { source_id: string; locator: string; note: string }[] }[];
}
export type Extraction = "not_started" | "pending" | "done" | "failed" | "skipped";

export interface Turn { index: number; speaker: "ai" | "elder"; text: string; at: string | null }
export interface Fact {
  session_id: string; domain: string; item: string;
  value: number | boolean | string | null;
  certainty: Certainty; period: Period;
  evidence_turn: number | null; evidence_quote: string | null;
}
export interface FactReviewState {
  session_id: string;
  fingerprint: string;
  facts: Fact[];
  reviews: { id: string; fact_index: number; original: Fact; replacement: Fact; reason: string; reviewed_at: string }[];
}
export interface Alert {
  id: string; client_id: string; session_id: string | null; call_id: string | null;
  severity: Severity; source: "emergency_rule" | "change_rule" | "no_answer";
  rule_id: string; evidence_quotes: string[];
  status: "new" | "acknowledged" | "resolved";
}
type AlertTransition = Exclude<Alert["status"], "new">;
export type DraftField = "service_use" | "satisfaction" | "condition_change" | "plan_review" | "overall_opinion";
export interface DraftPeriod { period_start: string; period_end: string }
export interface DraftEvidence {
  session_id: string;
  fact_index: number | null;
  turn_index: number;
  quote: string;
  turn_text: string;
  observed_on: string;
}
export interface DraftSentence {
  id: string;
  field: DraftField;
  text: string;
  fact_refs: DraftEvidence[];
  edited: boolean;
}
export interface RecordDraft extends DraftPeriod {
  id: string;
  client_id: string;
  status: "draft" | "approved";
  revision: number;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  generation: number;
  source_record_id: string | null;
  source_session_ids: string[];
  sentences: DraftSentence[];
  inferences: { text: string; fact_refs: DraftEvidence[] }[];
  followups: { domain: string; question: string; items: string[] }[];
}
export type DraftEdit = Pick<DraftSentence, "id" | "text">;
export interface DraftSourceStatus {
  record_id: string;
  revision: number;
  is_current: boolean;
  ready_sessions: number;
  pending_session_ids: string[];
  failed_session_ids: string[];
  source_session_ids: string[];
}
export interface MeetingDraft extends DraftPeriod {
  id: string;
  record_id: string;
  client_id: string;
  source_revision: number;
  status: "draft";
  revision: number;
  created_at: string;
  updated_at: string;
  source_outdated: boolean;
  reasons: DraftSentence[];
  service_review_options: string[];
  original_service_review_options: string[];
  service_options_edited: boolean;
  staff_notes: string;
}
export interface MeetingDraftDecision {
  revision: number;
  plan_review_needed: true;
  sentence_ids: string[];
}
export interface MeetingDraftEdit {
  revision: number;
  sentence_ids: string[];
  staff_notes: string;
  service_review_options: string[];
}
export interface SessionView {
  id: string; client_id: string; state: SessionState;
  started_at: string | null; ended_at: string | null;
  turns: Turn[]; awaiting_reply: boolean; alerts: Alert[]; facts: Fact[];
  interviewer: string | null;
  rejected_facts: number; extraction: Extraction; extraction_note: string | null;
  speech_token?: string;
  asked_questions: { turn_index: number; id: string; version: string; text: string; source_ids: string[] }[];
}
export interface SupportPlan {
  client: {
    id: string; alias: string; age_band: string; living: string;
    baseline_adl: Record<string, string>;
  };
  goals: string[];
  services: { kind: string; provider: string; per_week: number }[];
  medications: { name: string; schedule: string }[];
  focus_domains: string[];
  checkin_weekdays: string[];
}
type ItemBase = { key: string; label: string };
export type DomainItem = ItemBase & (
  | { kind: "count"; unit: string; min: number; max: number }
  | { kind: "scale"; min: number; max: number; anchors: Record<string, string> }
  | { kind: "bool" }
  | { kind: "choice"; options: string[] }
);
type DomainRule = { id: string; item: string; severity: Severity } & (
  | { kind: "increase" | "decrease"; sessions: number }
  | { kind: "event"; equals: number | boolean | string; occurrences: number }
);
export interface DomainSpec {
  id: string; label: string; adl: string[]; questions: string[];
  items: DomainItem[]; rules: DomainRule[];
}

const fallback = "오류가 생겼어요. 다시 시도해 주세요.";
const statusMessages: Record<number, string> = {
  401: "비밀번호가 필요해요. 페이지를 새로 고쳐 주세요.",
  404: "찾을 수 없어요.",
  409: "이미 끝난 안부예요.",
  422: "한 글자 이상, 500자 이하로 적어 주세요.",
  429: "요청이 많아요. 잠시 후 다시 시도해 주세요.",
  503: "시연 공간을 준비하지 못했어요. 잠시 후 다시 시도해 주세요.",
};
class ApiError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}
export function apiErrorStatus(error: unknown): number | undefined {
  return error instanceof ApiError ? error.status : undefined;
}
export function apiErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return "인터넷이나 서버에 연결되지 않았어요. 연결을 확인해 주세요.";
  return fallback;
}
function invalid(): never { throw new ApiError(fallback); }
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function record(value: unknown): Record<string, unknown> { return isRecord(value) ? value : invalid(); }
export function string(value: unknown): string { return typeof value === "string" ? value : invalid(); }
export function number(value: unknown): number { return typeof value === "number" && Number.isFinite(value) ? value : invalid(); }
export function boolean(value: unknown): boolean { return typeof value === "boolean" ? value : invalid(); }
export function nullable<T>(value: unknown, parse: (input: unknown) => T): T | null { return value === null ? null : parse(value); }
export function array<T>(value: unknown, parse: (input: unknown) => T): T[] {
  return Array.isArray(value) ? value.map((item: unknown) => parse(item)) : invalid();
}
export function literal<const T extends string>(value: unknown, options: readonly T[]): T {
  return options.find((option) => option === value) ?? invalid();
}
function scalar(value: unknown): number | boolean | string {
  if (typeof value === "string" || typeof value === "boolean") return value;
  return number(value);
}
function strings(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).map(([key, entry]) => [key, string(entry)]));
}
function parseTurn(input: unknown): Turn {
  const v = record(input);
  return { index: number(v.index), speaker: literal(v.speaker, ["ai", "elder"]), text: string(v.text), at: nullable(v.at, string) };
}
function parseFact(input: unknown): Fact {
  const v = record(input);
  return {
    session_id: string(v.session_id), domain: string(v.domain), item: string(v.item), value: nullable(v.value, scalar),
    certainty: literal(v.certainty, ["confirmed", "inferred", "unconfirmed"]), period: literal(v.period, ["today", "since_last", "earlier"]),
    evidence_turn: nullable(v.evidence_turn, number), evidence_quote: nullable(v.evidence_quote, string),
  };
}
function parseSeverity(value: unknown): Severity { return literal(value, ["urgent", "warning", "watch"]); }
function parseAlert(input: unknown): Alert {
  const v = record(input);
  return {
    id: string(v.id), client_id: string(v.client_id), session_id: nullable(v.session_id, string),
    call_id: nullable(v.call_id ?? null, string), severity: parseSeverity(v.severity),
    source: literal(v.source, ["emergency_rule", "change_rule", "no_answer"]), rule_id: string(v.rule_id),
    evidence_quotes: array(v.evidence_quotes, string), status: literal(v.status, ["new", "acknowledged", "resolved"]),
  };
}
function parseDraftEvidence(input: unknown): DraftEvidence {
  const v = record(input);
  return {
    session_id: string(v.session_id), fact_index: nullable(v.fact_index ?? null, number), turn_index: number(v.turn_index),
    quote: string(v.quote), turn_text: string(v.turn_text), observed_on: string(v.observed_on),
  };
}
function parseDraftSentence(input: unknown): DraftSentence {
  const sentence = record(input);
  const id = string(sentence.id);
  const field = literal(sentence.field, ["service_use", "satisfaction", "condition_change", "plan_review", "overall_opinion"]);
  const refs = array(sentence.fact_refs, parseDraftEvidence);
  const edited = boolean(sentence.edited);
  const text = string(sentence.text);
  // Saved drafts may carry the old stock sentence in a field that was never filled.
  return { id, field, fact_refs: refs, edited, text: id === `empty:${field}` && !edited && !refs.length ? "미기록" : text };
}
function parseDraft(input: unknown): RecordDraft {
  const v = record(input);
  return {
    id: string(v.id), client_id: string(v.client_id), period_start: string(v.period_start), period_end: string(v.period_end),
    status: literal(v.status, ["draft", "approved"]), revision: number(v.revision),
    created_at: string(v.created_at), updated_at: string(v.updated_at), approved_at: nullable(v.approved_at, string),
    generation: v.generation === undefined ? 1 : number(v.generation),
    source_record_id: v.source_record_id === undefined ? null : nullable(v.source_record_id, string),
    source_session_ids: v.source_session_ids === undefined ? [] : array(v.source_session_ids, string),
    sentences: array(v.sentences, parseDraftSentence),
    inferences: array(v.inferences, (input) => {
      const inference = record(input);
      return { text: string(inference.text), fact_refs: array(inference.fact_refs, parseDraftEvidence) };
    }),
    followups: array(v.followups, (input) => {
      const followup = record(input);
      return { domain: string(followup.domain), question: string(followup.question), items: array(followup.items, string) };
    }),
  };
}
function parseMeetingDraft(input: unknown): MeetingDraft {
  const v = record(input);
  return {
    id: string(v.id), revision: number(v.revision), created_at: string(v.created_at), updated_at: string(v.updated_at),
    source_outdated: boolean(v.source_outdated), staff_notes: string(v.staff_notes),
    record_id: string(v.record_id), client_id: string(v.client_id), source_revision: number(v.source_revision),
    period_start: string(v.period_start), period_end: string(v.period_end), status: literal(v.status, ["draft"]),
    reasons: array(v.reasons, parseDraftSentence), service_review_options: array(v.service_review_options, string),
    original_service_review_options: array(v.original_service_review_options, string), service_options_edited: boolean(v.service_options_edited),
  };
}
export function parseSession(input: unknown): SessionView {
  const v = record(input);
  return {
    id: string(v.id), client_id: string(v.client_id), state: literal(v.state, ["scheduled", "in_progress", "completed", "stopped", "escalated", "no_answer"]),
    started_at: nullable(v.started_at, string), ended_at: nullable(v.ended_at, string), turns: array(v.turns, parseTurn),
    awaiting_reply: boolean(v.awaiting_reply), alerts: array(v.alerts, parseAlert), facts: array(v.facts, parseFact),
    rejected_facts: number(v.rejected_facts), extraction: literal(v.extraction, ["not_started", "pending", "done", "failed", "skipped"]),
    extraction_note: nullable(v.extraction_note, string), interviewer: nullable(v.interviewer ?? null, string),
    speech_token: v.speech_token === undefined ? undefined : string(v.speech_token),
    asked_questions: v.asked_questions === undefined ? [] : array(v.asked_questions, (input) => {
      const q = record(input); return { turn_index:number(q.turn_index), id:string(q.id),version:string(q.version),
        text:string(q.text),source_ids:array(q.source_ids,string) };
    }),
  };
}
function parsePlan(input: unknown): SupportPlan {
  const v = record(input);
  const client = record(v.client);
  return {
    client: {
      id: string(client.id), alias: string(client.alias), age_band: string(client.age_band),
      living: string(client.living), baseline_adl: strings(client.baseline_adl),
    },
    goals: array(v.goals, string), focus_domains: array(v.focus_domains, string),
    checkin_weekdays: v.checkin_weekdays === undefined ? [] : array(v.checkin_weekdays, string),
    services: array(v.services, (input) => {
      const service = record(input);
      return { kind: string(service.kind), provider: string(service.provider), per_week: number(service.per_week) };
    }),
    medications: array(v.medications, (input) => {
      const medication = record(input);
      return { name: string(medication.name), schedule: string(medication.schedule) };
    }),
  };
}
function parseItem(input: unknown): DomainItem {
  const v = record(input);
  const base = { key: string(v.key), label: string(v.label) };
  const kind = literal(v.kind, ["count", "scale", "bool", "choice"]);
  switch (kind) {
    case "count": return { ...base, kind, unit: string(v.unit), min: number(v.min), max: number(v.max) };
    case "scale": return { ...base, kind, min: number(v.min), max: number(v.max), anchors: strings(v.anchors) };
    case "bool": return { ...base, kind };
    case "choice": return { ...base, kind, options: array(v.options, string) };
    default: { const exhaustive: never = kind; return exhaustive; }
  }
}
function parseRule(input: unknown): DomainRule {
  const v = record(input);
  const base = { id: string(v.id), item: string(v.item), severity: parseSeverity(v.severity) };
  const kind = literal(v.kind, ["increase", "decrease", "event"]);
  switch (kind) {
    case "increase": case "decrease": return { ...base, kind, sessions: number(v.sessions) };
    case "event": return { ...base, kind, equals: scalar(v.equals), occurrences: number(v.occurrences) };
    default: { const exhaustive: never = kind; return exhaustive; }
  }
}
function parseDomain(input: unknown): DomainSpec {
  const v = record(input);
  return {
    id: string(v.id), label: string(v.label), adl: array(v.adl, string), questions: array(v.questions, string),
    items: array(v.items, parseItem), rules: array(v.rules, parseRule),
  };
}
export type HttpRequest = {
  path: string; signal?: AbortSignal;
  timeoutMs?: number;
  body?: object;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  errorMessages?: Record<number, string>;
  useServerDetail?: boolean;
  acceptDemoChange?: boolean;
  /** Lets the request finish after the page closes. */
  keepalive?: boolean;
};
let demoRunId: string | null = null;
let demoChanged = false;
export function hasDemoChanged(): boolean { return demoChanged; }
async function send({ path, signal, body, method = "GET", errorMessages, useServerDetail = false, acceptDemoChange = false, keepalive = false }: HttpRequest): Promise<Response> {
  if (demoChanged) throw new ApiError("시연 자료가 새로 준비됐어요. 작성 중인 내용을 확인한 뒤 새 시연 화면을 열어 주세요.", 409);
  const multipart = body instanceof FormData;
  const response = await fetch(path, {
    method, signal, keepalive, credentials: "same-origin",
    headers: { ...(demoRunId === null ? {} : { "X-Demo-Run-Id": demoRunId }),
      ...(body === undefined || multipart ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }),
  });
  const currentRun = response.headers.get("X-Demo-Run-Id");
  if (currentRun && demoRunId !== null && currentRun !== demoRunId && !(acceptDemoChange && response.ok)) {
    demoChanged = true;
    window.dispatchEvent(new Event("dolbom:demo-changed"));
    throw new ApiError("시연 자료가 새로 준비됐어요. 작성 중인 내용을 확인한 뒤 새 시연 화면을 열어 주세요.", 409);
  }
  if (currentRun) demoRunId = currentRun;
  if (!response.ok) {
    const body: unknown = useServerDetail ? await response.json().catch(() => null) : null;
    const detail = isRecord(body) && typeof body.detail === "string" ? body.detail : null;
    throw new ApiError(detail ?? errorMessages?.[response.status] ?? statusMessages[response.status] ?? fallback, response.status);
  }
  return response;
}
export async function request<T>({ parse, ...options }: HttpRequest & { parse: (input: unknown, response: Response) => T }): Promise<T> {
  const caller = options.signal;
  const cancelled = () => caller?.reason === undefined ? new DOMException("The operation was aborted.", "AbortError") : caller.reason;
  if (caller?.aborted) throw cancelled();

  const controller = new AbortController();
  let rejectCancelled!: (reason: unknown) => void;
  const cancellation = new Promise<never>((_resolve, reject) => { rejectCancelled = reject; });
  const relay = () => {
    if (controller.signal.aborted) return;
    const reason = cancelled();
    rejectCancelled(reason);
    controller.abort(reason);
  };
  caller?.addEventListener("abort", relay, { once: true });
  const timeoutMs = options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : 20_000;
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    const error = new ApiError("서버 응답이 지연되고 있어요. 잠시 후 다시 시도해 주세요.");
    rejectCancelled(error);
    controller.abort(error);
  }, timeoutMs);
  try {
    // Keep one deadline through response.json(), including error-detail bodies in send().
    // Racing cancellation also releases the UI if a transport fails to honor abort.
    return await Promise.race([(async () => {
      const response = await send({ ...options, signal: controller.signal });
      return parse(await response.json(), response);
    })(), cancellation]);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", relay);
  }
}
export const getDomains = (signal?: AbortSignal) => request({ path: "/api/domains", signal, parse: (v) => array(v, parseDomain) });
export const getQuestionBank = (signal?: AbortSignal) => request({ path: "/api/questionnaire", signal,
  parse: (input): QuestionBank => {
    const v = record(input);
    return { version: string(v.version), notice: string(v.notice),
      sources: array(v.sources, (input) => { const s = record(input); return {
        id:string(s.id), title:string(s.title), publisher:string(s.publisher), year:number(s.year), url:string(s.url) }; }),
      questions: array(v.questions, (input) => { const q = record(input); return {
        id:string(q.id), domain:string(q.domain), domain_label:string(q.domain_label), item:string(q.item),
        label:string(q.label), text:string(q.text), period:string(q.period), answer_format:string(q.answer_format),
        reference_kind:string(q.reference_kind), refs:array(q.refs, (input) => { const r = record(input);
          return {source_id:string(r.source_id),locator:string(r.locator),note:string(r.note)}; }),
      }; }),
    };
  },
});
export let voicePlayback: "buffered" | "stream" | null = null;
export const getClients = (signal?: AbortSignal) => request({
  path: "/api/clients", signal, parse: (v, response) => {
    const playback = response.headers.get("X-TTS-Playback");
    voicePlayback = playback === "buffered" || playback === "stream" ? playback : null;
    return array(v, parsePlan);
  },
});
function parseClientPlan(input: unknown): { plan: SupportPlan; revision: number } {
  const v = record(input);
  return { plan: parsePlan(v.plan), revision: number(v.revision) };
}
export const getClientPlan = (clientId: string, signal?: AbortSignal) => request({
  path: `/api/clients/${encodeURIComponent(clientId)}/plan`, signal, parse: parseClientPlan,
});
export const createClient = (plan: SupportPlan) => request({
  path: "/api/clients", method: "POST", body: plan, parse: parseClientPlan, useServerDetail: true,
  errorMessages: { 422: "입력 항목의 글자 수, 주 횟수와 선택값을 확인해 주세요." },
});
export const saveClientPlan = (clientId: string, revision: number, plan: SupportPlan) => request({
  path: `/api/clients/${encodeURIComponent(clientId)}/plan`, method: "PATCH", body: { revision, plan },
  parse: parseClientPlan, useServerDetail: true,
  errorMessages: { 422: "입력 항목의 글자 수, 주 횟수와 선택값을 확인해 주세요." },
});
export interface DemoStatus { enabled: boolean; day: string | null; reset_due: boolean; run_id: string | null; busy: boolean }
function parseDemoStatus(input: unknown): DemoStatus {
  const v = record(input);
  return { enabled: boolean(v.enabled), day: nullable(v.day, string), reset_due: boolean(v.reset_due),
    run_id: nullable(v.run_id, string), busy: boolean(v.busy) };
}
export const getDemoStatus = (signal?: AbortSignal) => request({ path: "/api/demo/status", signal, parse: parseDemoStatus });
export const resetDemo = () => request({ path: "/api/demo/reset", method: "POST", body: { confirm: true },
  parse: parseDemoStatus, useServerDetail: true, acceptDemoChange: true });
export const getUpcomingCheckins = (signal?: AbortSignal) => request({
  path: "/api/upcoming-checkins", signal,
  parse: (value) => array(value, (input): UpcomingCheckin => {
    const checkin = record(input);
    const date = string(checkin.scheduled_for);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return invalid();
    return { client_id: string(checkin.client_id), alias: string(checkin.alias), scheduled_for: date };
  }),
});
export const getAlerts = (signal?: AbortSignal) => request({ path: "/api/alerts", signal, parse: (v) => array(v, parseAlert) });
export const updateAlertStatus = (id: string, status: AlertTransition) => request({
  path: `/api/alerts/${encodeURIComponent(id)}`, method: "PATCH", body: { status }, parse: parseAlert,
  errorMessages: { 409: "알림 상태가 이미 바뀌었어요. 최신 상태를 확인해 주세요." },
});
const draftPath = (id: string) => `/api/drafts/${encodeURIComponent(id)}`;
const clientDraftPath = (clientId: string) => `/api/clients/${encodeURIComponent(clientId)}/drafts`;
export const getClientDrafts = (clientId: string, signal?: AbortSignal) =>
  request({ path: clientDraftPath(clientId), signal, parse: (v) => array(v, parseDraft) });
export const getDraft = (id: string) => request({ path: draftPath(id), parse: parseDraft });
export const getDraftSourceStatus = (id: string, signal?: AbortSignal) => request({
  path: `${draftPath(id)}/source-status`, signal,
  parse: (input): DraftSourceStatus => {
    const v = record(input);
    return { record_id: string(v.record_id), revision: number(v.revision), is_current: boolean(v.is_current),
      ready_sessions: number(v.ready_sessions), pending_session_ids: array(v.pending_session_ids, string),
      failed_session_ids: array(v.failed_session_ids, string), source_session_ids: array(v.source_session_ids, string) };
  },
});
export const refreshDraft = (draft: RecordDraft) => request({
  path: `${draftPath(draft.id)}/refresh`, method: "POST", body: { revision: draft.revision },
  parse: parseDraft, useServerDetail: true,
});
export const createDraft = (clientId: string, period: DraftPeriod) => request({
  path: clientDraftPath(clientId), method: "POST", body: period, parse: parseDraft, useServerDetail: true,
  errorMessages: { 409: "기록을 아직 만들 수 없어요. 선택한 기간의 안부 기록을 확인해 주세요.", 422: "시작일과 종료일을 확인해 주세요." },
});
const draftMutationErrors = { 409: "기록이 바뀌었어요. 최신 버전을 확인해 주세요.", 422: "문장마다 1~2,000자를 적어 주세요." };
export const saveDraft = (id: string, revision: number, sentences: DraftEdit[]) => request({
  path: draftPath(id), method: "PATCH", body: { revision, sentences }, parse: parseDraft, useServerDetail: true, errorMessages: draftMutationErrors,
});
export const approveDraft = (id: string, revision: number) => request({
  path: `${draftPath(id)}/approve`, method: "POST", body: { revision }, parse: parseDraft, useServerDetail: true, errorMessages: draftMutationErrors,
});
export const previewMeetingDraft = (id: string, decision: MeetingDraftDecision) => request({
  path: `${draftPath(id)}/meeting`, method: "POST", body: decision, parse: parseMeetingDraft, useServerDetail: true,
});
const meetingPath = (id: string) => `/api/meeting-drafts/${encodeURIComponent(id)}`;
export const getMeetingDrafts = (recordId: string, signal?: AbortSignal) => request({
  path: `${draftPath(recordId)}/meetings`, signal, parse: (v) => array(v, parseMeetingDraft), useServerDetail: true,
});
export const getMeetingDraft = (id: string) => request({ path: meetingPath(id), parse: parseMeetingDraft, useServerDetail: true });
export const saveMeetingDraft = (id: string, edit: MeetingDraftEdit) => request({
  path: meetingPath(id), method: "PATCH", body: edit, parse: parseMeetingDraft, useServerDetail: true,
});
async function saveHtml(filename: string, options: HttpRequest): Promise<void> {
  const response = await send({ ...options, useServerDetail: true });
  if (!response.headers.get("Content-Type")?.startsWith("text/html")) invalid();
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
export const downloadDraft = (draft: RecordDraft) => saveHtml(
  `돌봄이음-모니터링-기록-${draft.period_end}-버전${draft.generation}-${draft.status === "draft" ? "초안" : "승인"}.html`,
  { path: `${draftPath(draft.id)}/export?revision=${draft.revision}` },
);
export const downloadMeetingDraft = (meeting: MeetingDraft) => saveHtml(
  `돌봄이음-통합지원회의-상정-자료-${meeting.period_end}-초안.html`,
  { path: `${meetingPath(meeting.id)}/export?revision=${meeting.revision}` },
);
export const getClientSessions = ({ clientId, signal }: { clientId: string; signal?: AbortSignal }) =>
  request({ path: `/api/clients/${encodeURIComponent(clientId)}/sessions`, signal, parse: (v) => array(v, parseSession) });
export const createSession = ({ clientId, signal }: { clientId: string; signal?: AbortSignal }) =>
  request({ path: "/api/sessions", method: "POST", body: { client_id: clientId }, signal, parse: parseSession });
export const getSession = ({ sessionId, signal }: { sessionId: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}`, signal, parse: parseSession });
export const getFactReview = (sessionId: string, signal?: AbortSignal) => request({
  path: `/api/sessions/${encodeURIComponent(sessionId)}/fact-review`, signal,
  parse: (input): FactReviewState => {
    const v = record(input);
    return { session_id: string(v.session_id), fingerprint: string(v.fingerprint), facts: array(v.facts, parseFact),
      reviews: array(v.reviews, (input) => { const review = record(input); return {
        id: string(review.id), fact_index: number(review.fact_index), original: parseFact(review.original),
        replacement: parseFact(review.replacement), reason: string(review.reason), reviewed_at: string(review.reviewed_at),
      }; }) };
  },
});
export const correctFact = (sessionId: string, fingerprint: string, factIndex: number,
  replacement: Omit<Fact, "session_id">, reason: string, signal?: AbortSignal) => request({
  path: `/api/sessions/${encodeURIComponent(sessionId)}/fact-review`, method: "PATCH", signal,
  body: { fingerprint, corrections: [{ fact_index: factIndex, replacement, reason }] },
  parse: parseSession, useServerDetail: true,
});
export const retrySessionExtraction = ({ sessionId, signal }: { sessionId: string; signal?: AbortSignal }) =>
  request({
    path: `/api/sessions/${encodeURIComponent(sessionId)}/retry-extraction`, method: "POST", signal, parse: parseSession,
    useServerDetail: true, errorMessages: { 409: "정리를 다시 시작할 수 없어요. 모델 연결과 안부 상태를 확인해 주세요." },
  });
export const replyToSession = ({ sessionId, text, preparedId, signal }: { sessionId: string; text: string; preparedId?: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}/reply`, method: "POST", body: { text, prepared_id: preparedId }, signal, parse: parseSession });
export const prepareReply = ({ sessionId, text, preparedId, expectedTurn, signal }: {
  sessionId: string; text: string; preparedId: string; expectedTurn: number; signal: AbortSignal;
}) => request({ path: `/api/sessions/${encodeURIComponent(sessionId)}/prepare-reply`, method: "POST",
  body: { text, prepared_id: preparedId, expected_turn: expectedTurn }, signal, parse: (v) => {
    const value = record(v); return { preparedId: string(value.prepared_id), ready: boolean(value.ready) };
  } });
export const cancelPreparedReply = async ({ sessionId, preparedId }: { sessionId: string; preparedId: string }) => {
  await send({ path: `/api/sessions/${encodeURIComponent(sessionId)}/prepare-reply/${encodeURIComponent(preparedId)}`,
    method: "DELETE" });
};
export const reportNoResponse = ({ sessionId, signal }: { sessionId: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}/no-response`, method: "POST", signal, parse: parseSession });
export const endSession = ({ sessionId, signal }: { sessionId: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}/end`, method: "POST", signal, parse: parseSession });
