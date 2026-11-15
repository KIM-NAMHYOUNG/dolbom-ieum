export type SessionState = "scheduled" | "in_progress" | "completed" | "escalated" | "no_answer";
export type Severity = "urgent" | "warning" | "watch";
export type Certainty = "confirmed" | "inferred" | "unconfirmed";
export type Period = "today" | "since_last" | "earlier";
export type Extraction = "not_started" | "pending" | "done" | "failed" | "skipped";

export interface Turn { index: number; speaker: "ai" | "elder"; text: string; at: string | null }
export interface Fact {
  session_id: string; domain: string; item: string;
  value: number | boolean | string | null;
  certainty: Certainty; period: Period;
  evidence_turn: number | null; evidence_quote: string | null;
}
export interface Alert {
  id: string; client_id: string; session_id: string;
  severity: Severity; source: "emergency_rule" | "change_rule" | "no_answer";
  rule_id: string; evidence_quotes: string[];
  status: "new" | "acknowledged" | "resolved";
}
export interface SessionView {
  id: string; client_id: string; state: SessionState;
  started_at: string | null; ended_at: string | null;
  turns: Turn[]; awaiting_reply: boolean; alerts: Alert[]; facts: Fact[];
  rejected_facts: number; extraction: Extraction; extraction_note: string | null;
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
};
class ApiError extends Error {}
export function apiErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return "인터넷이나 서버에 연결되지 않았어요. 연결을 확인해 주세요.";
  return fallback;
}
function invalid(): never { throw new ApiError(fallback); }
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function record(value: unknown): Record<string, unknown> { return isRecord(value) ? value : invalid(); }
function string(value: unknown): string { return typeof value === "string" ? value : invalid(); }
function number(value: unknown): number { return typeof value === "number" && Number.isFinite(value) ? value : invalid(); }
function boolean(value: unknown): boolean { return typeof value === "boolean" ? value : invalid(); }
function nullable<T>(value: unknown, parse: (input: unknown) => T): T | null { return value === null ? null : parse(value); }
function array<T>(value: unknown, parse: (input: unknown) => T): T[] {
  return Array.isArray(value) ? value.map((item: unknown) => parse(item)) : invalid();
}
function literal<const T extends string>(value: unknown, options: readonly T[]): T {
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
    id: string(v.id), client_id: string(v.client_id), session_id: string(v.session_id), severity: parseSeverity(v.severity),
    source: literal(v.source, ["emergency_rule", "change_rule", "no_answer"]), rule_id: string(v.rule_id),
    evidence_quotes: array(v.evidence_quotes, string), status: literal(v.status, ["new", "acknowledged", "resolved"]),
  };
}
function parseSession(input: unknown): SessionView {
  const v = record(input);
  return {
    id: string(v.id), client_id: string(v.client_id), state: literal(v.state, ["scheduled", "in_progress", "completed", "escalated", "no_answer"]),
    started_at: nullable(v.started_at, string), ended_at: nullable(v.ended_at, string), turns: array(v.turns, parseTurn),
    awaiting_reply: boolean(v.awaiting_reply), alerts: array(v.alerts, parseAlert), facts: array(v.facts, parseFact),
    rejected_facts: number(v.rejected_facts), extraction: literal(v.extraction, ["not_started", "pending", "done", "failed", "skipped"]),
    extraction_note: nullable(v.extraction_note, string),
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
async function request<T>({ path, parse, signal, body, method = "GET" }: {
  path: string; parse: (input: unknown) => T; signal?: AbortSignal;
  body?: { client_id: string } | { text: string }; method?: "GET" | "POST";
}): Promise<T> {
  const response = await fetch(path, {
    method, signal, credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new ApiError(statusMessages[response.status] ?? fallback);
  const value: unknown = await response.json();
  return parse(value);
}
export const getDomains = (signal?: AbortSignal) => request({ path: "/api/domains", signal, parse: (v) => array(v, parseDomain) });
export const getClients = (signal?: AbortSignal) => request({ path: "/api/clients", signal, parse: (v) => array(v, parsePlan) });
export const getClientSessions = ({ clientId, signal }: { clientId: string; signal?: AbortSignal }) =>
  request({ path: `/api/clients/${encodeURIComponent(clientId)}/sessions`, signal, parse: (v) => array(v, parseSession) });
export const createSession = ({ clientId, signal }: { clientId: string; signal?: AbortSignal }) =>
  request({ path: "/api/sessions", method: "POST", body: { client_id: clientId }, signal, parse: parseSession });
export const getSession = ({ sessionId, signal }: { sessionId: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}`, signal, parse: parseSession });
export const replyToSession = ({ sessionId, text, signal }: { sessionId: string; text: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}/reply`, method: "POST", body: { text }, signal, parse: parseSession });
export const reportNoResponse = ({ sessionId, signal }: { sessionId: string; signal?: AbortSignal }) =>
  request({ path: `/api/sessions/${encodeURIComponent(sessionId)}/no-response`, method: "POST", signal, parse: parseSession });
