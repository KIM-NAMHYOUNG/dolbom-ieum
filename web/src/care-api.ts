import { array, boolean, getAlerts, literal, nullable, number, parseSession, record, request, string } from "./api";
import type { Alert, SessionView } from "./api";
import type { SpeechPrompt, SpeechScore } from "./speechCheck";

export interface WelfareTip { id: string; name: string; say: string; who: string; cost: string; contact: string; page: number }
export interface WelfareOffer {
  session_id: string; client_id: string; tip: WelfareTip | null; offered_at: string;
  reply: string | null; answer: "yes" | "no" | "unclear" | null;
}
export interface Emergency { certain: boolean; category: string; label: string; hotline: string; confirm: string }
/** An emergency and the question it came from, or null when no current answer holds those words. */
export type Notice = Emergency & { index: number | null };
export interface Visit {
  session: SessionView;
  items: { index: number; label: string; question: string; answer: string }[];
  emergency: Emergency | null;
  waiting: Notice[];
}
export interface CareStep { id: string; label: string; owner: string; workdays: number | null; page: number | null }
export interface CareRow {
  client_id: string; alias: string; dates: Record<string, string>; sample: boolean;
  next: string; since: string | null; due: string | null; monitored: string | null; requests: number;
}
export interface CareProcess { today: string; steps: CareStep[]; rows: CareRow[] }

function parseTip(input: unknown): WelfareTip {
  const v = record(input);
  return { id: string(v.id), name: string(v.name), say: string(v.say), who: string(v.who), cost: string(v.cost),
    contact: string(v.contact), page: number(v.page) };
}
function parseOffer(input: unknown): WelfareOffer {
  const v = record(input);
  return {
    session_id: string(v.session_id), client_id: string(v.client_id), tip: nullable(v.tip, parseTip),
    offered_at: string(v.offered_at), reply: nullable(v.reply, string),
    answer: nullable(v.answer, value => literal(value, ["yes", "no", "unclear"])),
  };
}
function parseEmergency(input: unknown): Emergency {
  const v = record(input);
  return { certain: boolean(v.certain), category: string(v.category), label: string(v.label),
    hotline: string(v.hotline), confirm: string(v.confirm) };
}
function parseVisit(input: unknown): Visit {
  const v = record(input);
  return {
    session: parseSession(v.session),
    items: array(v.items, entry => {
      const item = record(entry);
      return { index: number(item.index), label: string(item.label), question: string(item.question), answer: string(item.answer) };
    }),
    emergency: nullable(v.emergency, parseEmergency),
    waiting: array(v.waiting, entry => ({ ...parseEmergency(entry), index: nullable(record(entry).index, number) })),
  };
}
function parseProcess(input: unknown): CareProcess {
  const v = record(input);
  return {
    today: string(v.today),
    steps: array(v.steps, entry => {
      const step = record(entry);
      return { id: string(step.id), label: string(step.label), owner: string(step.owner),
        workdays: nullable(step.workdays, number), page: nullable(step.page, number) };
    }),
    rows: array(v.rows, entry => {
      const row = record(entry);
      return {
        client_id: string(row.client_id), alias: string(row.alias), sample: boolean(row.sample),
        dates: Object.fromEntries(Object.entries(record(row.dates)).map(([step, day]) => [step, string(day)])),
        next: string(row.next), since: nullable(row.since, string), due: nullable(row.due, string),
        monitored: nullable(row.monitored, string), requests: number(row.requests),
      };
    }),
  };
}

const clientPath = (clientId: string) => `/api/clients/${encodeURIComponent(clientId)}`;
const visitPath = (sessionId: string) => `/api/visits/${encodeURIComponent(sessionId)}`;
const visitErrors = { 409: "이미 마친 면담입니다.", 422: "답은 500자까지 적을 수 있습니다." };

export const getTodayTip = (clientId: string, signal: AbortSignal) => request({
  path: `${clientPath(clientId)}/welfare`, signal, parse: input => {
    const v = record(input);
    return { tip: nullable(v.today, parseTip), source: string(v.source), url: string(v.url) };
  },
});
export const getWelfareRequests = (signal: AbortSignal) =>
  request({ path: "/api/welfare/requests", signal, parse: v => array(v, parseOffer) });
export const handleWelfareRequest = (sessionId: string) =>
  request({ path: `/api/welfare/requests/${encodeURIComponent(sessionId)}/handled`, method: "POST", parse: parseOffer });

export const startVisit = (clientId: string, interviewer: string) => request({
  path: "/api/visits", method: "POST", body: { client_id: clientId, interviewer }, parse: parseVisit,
  errorMessages: { 422: "면담하는 분 이름을 40자 안으로 적어 주세요." },
});
export const getVisit = (sessionId: string, signal: AbortSignal) => request({ path: visitPath(sessionId), signal, parse: parseVisit });
export const answerVisit = (sessionId: string, index: number, text: string) => request({
  path: `${visitPath(sessionId)}/answers/${index}`, method: "PUT", body: { text }, keepalive: true, parse: parseVisit, errorMessages: visitErrors,
});
export const reportVisitEmergency = (sessionId: string, category: string, index: number | null) => request({
  path: `${visitPath(sessionId)}/emergency`, method: "POST", body: { category, index }, parse: parseVisit, errorMessages: visitErrors,
});
export const finishVisit = (sessionId: string) =>
  request({ path: `${visitPath(sessionId)}/finish`, method: "POST", parse: parseSession });

export const getSpeechPrompts = (signal: AbortSignal) => request({
  path: "/api/speech-check", signal, parse: input => array(input, (entry): SpeechPrompt => {
    const v = record(entry);
    return { id: string(v.id), ask: string(v.ask), emergency: boolean(v.emergency) };
  }),
});
export const scoreSpeech = (said: string, heard: string) => request({
  path: "/api/speech-check", method: "POST", body: { said, heard }, parse: (input): SpeechScore => {
    const v = record(input);
    return { cer: number(v.cer), caught: boolean(v.caught) };
  },
});

export const getCareProcess = (signal: AbortSignal) => request({ path: "/api/care-process", signal, parse: parseProcess });
export const saveCareDates = (clientId: string, dates: Record<string, string>) => request({
  path: `${clientPath(clientId)}/care-process`, method: "PUT", body: { dates }, parse: parseProcess,
  errorMessages: { 422: "날짜는 단계 순서대로, 오늘까지만 적을 수 있습니다." },
});

/** Calls back with the alerts now and every 15 seconds. Returns a function that stops it. */
export function watchAlerts(apply: (alerts: Alert[]) => void): () => void {
  const controller = new AbortController();
  const load = () => getAlerts(controller.signal).then(
    alerts => { if (!controller.signal.aborted) apply(alerts); },
    () => undefined, // Keep the last known alerts. The next try may succeed.
  );
  void load();
  const timer = window.setInterval(load, 15_000);
  return () => { window.clearInterval(timer); controller.abort(); };
}
