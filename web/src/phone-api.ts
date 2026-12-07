import { parseSession, request as requestJson } from "./api";
import type { HttpRequest, SessionView } from "./api";

function request<T>(options: HttpRequest & { parse: (input: unknown) => T }): Promise<T> {
  return requestJson({ ...options, timeoutMs: 12_000 });
}

export type CallStatus = "queued" | "ringing" | "in_progress" | "completed" | "stopped" | "no_answer" | "escalated" | "cancelled";
export interface PhoneStatus {
  configured: boolean;
  live_calling: boolean;
  provider: string;
  demo_available: boolean;
  recording_available: boolean;
  message: string;
}
export interface CallRecord {
  id: string;
  client_id: string;
  mode: "demo" | "web";
  provider: "simulated" | "browser";
  direction: "outbound";
  status: CallStatus;
  revision: number;
  session_id: string | null;
  created_at: string;
  scheduled_for: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  recording_status: "not_recorded";
  recording_note: string;
  events: { id: string; type: string; at: string; note: string }[];
}
export interface CallDetail { call: CallRecord; session: SessionView | null }
export interface CallHistoryRow {
  call_id: string | null;
  session_id: string | null;
  client_id: string;
  alias: string;
  channel: "web" | "demo" | "checkin" | "visit";
  occurred_at: string | null;
  state: CallStatus | "scheduled";
  review_status: "pending" | "draft" | "approved" | null;
}

function invalid(): never { throw new Error("통화 이력 응답을 읽을 수 없어요. 새로 불러와 주세요."); }
function object(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : invalid();
}
function text(input: unknown): string { return typeof input === "string" ? input : invalid(); }
function bool(input: unknown): boolean { return typeof input === "boolean" ? input : invalid(); }
function numeric(input: unknown): number { return typeof input === "number" && Number.isFinite(input) && input >= 0 ? input : invalid(); }
function timestamp(input: unknown): string {
  const value = text(input);
  return Number.isFinite(Date.parse(value)) ? value : invalid();
}
function nullable<T>(input: unknown, parse: (input: unknown) => T): T | null { return input === null ? null : parse(input); }
function list<T>(input: unknown, parse: (input: unknown) => T): T[] { return Array.isArray(input) ? input.map(parse) : invalid(); }
function literal<T extends string>(input: unknown, values: readonly T[]): T {
  return typeof input === "string" && values.includes(input as T) ? input as T : invalid();
}
function parseCall(input: unknown): CallRecord {
  const v = object(input);
  const revision = numeric(v.revision);
  if (!Number.isInteger(revision) || revision < 1) invalid();
  const mode = literal(v.mode, ["demo", "web"]);
  const provider = literal(v.provider, ["simulated", "browser"]);
  if ((mode === "web") !== (provider === "browser")) invalid();
  return {
    id: text(v.id), client_id: text(v.client_id), mode, provider, direction: literal(v.direction, ["outbound"]),
    status: literal(v.status, ["queued", "ringing", "in_progress", "completed", "stopped", "no_answer", "escalated", "cancelled"]),
    revision, session_id: nullable(v.session_id, text), created_at: timestamp(v.created_at),
    scheduled_for: v.scheduled_for == null ? null : timestamp(v.scheduled_for),
    started_at: nullable(v.started_at, timestamp), ended_at: nullable(v.ended_at, timestamp),
    duration_seconds: nullable(v.duration_seconds, numeric), recording_status: literal(v.recording_status, ["not_recorded"]),
    recording_note: text(v.recording_note), events: list(v.events, (input) => {
      const event = object(input); return { id: text(event.id), type: text(event.type), at: timestamp(event.at), note: text(event.note) };
    }),
  };
}
function parseDetail(input: unknown): CallDetail {
  const v = object(input);
  const call = parseCall(v.call);
  const session = nullable(v.session, parseSession);
  if (session && (session.id !== call.session_id || session.client_id !== call.client_id)) invalid();
  return { call, session };
}
const callPath = (id: string) => `/api/calls/${encodeURIComponent(id)}`;
export const getPhoneStatus = (signal?: AbortSignal) => request({ path: "/api/telephony/status", signal,
  parse: (input): PhoneStatus => {
    const v = object(input); return { configured: bool(v.configured), live_calling: bool(v.live_calling), provider: text(v.provider),
      demo_available: bool(v.demo_available), recording_available: bool(v.recording_available), message: text(v.message) };
  },
});
export const getClientCalls = (clientId: string, signal?: AbortSignal) => request({
  path: `/api/clients/${encodeURIComponent(clientId)}/calls`, signal, parse: (v) => list(v, parseCall),
});
export const getCallHistory = (signal?: AbortSignal) => request({
  path: "/api/call-history", signal, parse: (v) => list(v, (input): CallHistoryRow => {
    const row = object(input);
    const callId = nullable(row.call_id, text);
    const sessionId = nullable(row.session_id, text);
    if (!callId && !sessionId) invalid();
    return {
      call_id: callId, session_id: sessionId, client_id: text(row.client_id), alias: text(row.alias),
      channel: literal(row.channel, ["web", "demo", "checkin", "visit"]), occurred_at: nullable(row.occurred_at, timestamp),
      state: literal(row.state, ["scheduled", "queued", "ringing", "in_progress", "completed", "stopped", "escalated", "no_answer", "cancelled"]),
      review_status: nullable(row.review_status, value => literal(value, ["pending", "draft", "approved"])),
    };
  }),
});
export const getCall = (id: string, signal?: AbortSignal) => request({ path: callPath(id), signal, parse: parseDetail, useServerDetail: true });
export const createDemoCall = (clientId: string, requestId: string, signal?: AbortSignal) => request({
  path: `/api/clients/${encodeURIComponent(clientId)}/calls/demo`, method: "POST", body: { request_id: requestId },
  signal, parse: parseDetail, useServerDetail: true,
});
export const createWebCall = (clientId: string, requestId: string, scheduledFor: string | null, signal?: AbortSignal) => request({
  path: `/api/clients/${encodeURIComponent(clientId)}/calls/web`, method: "POST",
  body: { request_id: requestId, ...(scheduledFor ? { scheduled_for: scheduledFor } : {}) },
  signal, parse: parseDetail, useServerDetail: true,
});
export const ringWebCall = (call: CallRecord, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/ring`, method: "POST", body: { revision: call.revision }, signal, parse: parseDetail, useServerDetail: true,
});
export const markCallMissed = (call: CallRecord, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/missed`, method: "POST", body: { revision: call.revision }, signal, parse: parseDetail, useServerDetail: true,
});
export const declineWebCall = (call: CallRecord, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/decline`, method: "POST", body: { revision: call.revision }, signal, parse: parseDetail, useServerDetail: true,
});
export const startDemoCall = (call: CallRecord, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/start`, method: "POST", body: { revision: call.revision }, signal, parse: parseDetail, useServerDetail: true,
});
export const replyToDemoCall = (call: CallRecord, answer: string, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/reply`, method: "POST", body: { revision: call.revision, text: answer }, signal, parse: parseDetail, useServerDetail: true,
});
export const endDemoCall = (call: CallRecord, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/end`, method: "POST", body: { revision: call.revision }, signal, parse: parseDetail, useServerDetail: true,
});
export const reportCallSilence = (call: CallRecord, signal?: AbortSignal) => request({
  path: `${callPath(call.id)}/no-response`, method: "POST", body: { revision: call.revision }, signal, parse: parseDetail, useServerDetail: true,
});
export const startCall = startDemoCall;
export const endCall = endDemoCall;
