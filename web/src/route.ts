import { validDay } from "./contactFilters.ts";

const callFilters = ["all", "active", "scheduled", "missed", "finished", "cancelled"] as const;
const recordFilters = ["all", "pending", "draft", "approved", "needs"] as const;
export type CallFilter = typeof callFilters[number];
export type RecordFilter = typeof recordFilters[number];

function filterOf<T extends string>(value: string | null, filters: readonly T[]): T {
  return filters.find(filter => filter === value) ?? filters[0];
}

export type Route =
  | { kind: "home" }
  | { kind: "checkin"; clientId: string | null }
  | { kind: "call"; clientId: string | null; view?: "booking" }
  | { kind: "staff"; sessionId: string | null }
  | { kind: "clients"; clientId: string | null }
  | { kind: "calls"; clientId: string | null; callId: string | null; sessionId: string | null; filter: CallFilter; day: string | null }
  | { kind: "records"; clientId: string | null; filter: RecordFilter; day: string | null }
  | { kind: "review"; sessionId: string | null; clientId: string | null; from: "calls" | "records"; filter: RecordFilter; day: string | null; callFilter: CallFilter; callDay: string | null; returnSessionId?: string }
  | { kind: "report"; sessionId: string | null }
  | { kind: "visit"; clientId: string | null; sessionId: string | null }
  | { kind: "process" }
  | { kind: "voice" }
  | { kind: "speech-check" };

export function parseRoute(hash: string): Route {
  const [path, query = ""] = hash.replace(/^#/, "").split("?");
  const params = new URLSearchParams(query);
  const clientId = params.get("client") || null;
  const sessionId = params.get("session") || null;
  const day = validDay(params.get("day"));
  const legacyReviewFilter = params.get("pending") === "1" ? "needs" : params.get("range") === "approved" ? "approved" : null;
  const documentFilter = filterOf(params.get("filter") ?? legacyReviewFilter, recordFilters);
  switch (path) {
    case "/checkin": return { kind: "checkin", clientId: params.get("client") || null };
    case "/call": {
      const clientId = params.get("client") || null;
      if (params.get("view") === "booking") return { kind: "call", clientId, view: "booking" };
      return { kind: "call", clientId };
    }
    case "/staff": {
      const sessionId = params.get("session") || null;
      return !sessionId && params.get("view") === "clients"
        ? { kind: "clients", clientId: params.get("client") || null }
        : { kind: "staff", sessionId };
    }
    case "/calls": {
      if (legacyReviewFilter) return { kind: "records", clientId, filter: legacyReviewFilter, day };
      return { kind: "calls", clientId, callId: params.get("call") || null, sessionId,
        filter: filterOf(params.get("filter"), callFilters), day };
    }
    case "/records": return { kind: "records", clientId, filter: documentFilter, day };
    case "/review": {
      const fromCalls = params.get("from") === "calls";
      const returnSessionId = fromCalls && params.get("returnSession");
      return {
        kind: "review", sessionId, clientId, filter: documentFilter, day: fromCalls ? null : day,
        from: fromCalls ? "calls" : "records", callFilter: filterOf(params.get("callFilter"), callFilters),
        callDay: fromCalls ? validDay(params.get("callDay")) : null,
        ...(returnSessionId && returnSessionId !== sessionId ? { returnSessionId } : {}),
      };
    }
    case "/report": return { kind: "report", sessionId: params.get("session") || null };
    case "/visit": return { kind: "visit", clientId, sessionId };
    case "/process": return { kind: "process" };
    case "/voice": return { kind: "voice" };
    case "/speech-check": return { kind: "speech-check" };
    default: return { kind: "home" };
  }
}

export function staffLink(sessionId: string): string {
  return `#/staff?${new URLSearchParams({ session: sessionId })}`;
}

export function clientsLink(clientId?: string | null): string {
  const params = new URLSearchParams({ view: "clients" });
  if (clientId) params.set("client", clientId);
  return `#/staff?${params}`;
}

export function reportLink(sessionId: string): string {
  return `#/report?${new URLSearchParams({ session: sessionId })}`;
}

export function callsLink({ clientId, callId, sessionId, filter = "all", day = null }: {
  clientId?: string | null; callId?: string | null; sessionId?: string | null; filter?: CallFilter; day?: string | null;
} = {}): string {
  const params = new URLSearchParams();
  if (clientId) params.set("client", clientId);
  if (callId) params.set("call", callId);
  if (sessionId) params.set("session", sessionId);
  if (filter !== "all") params.set("filter", filter);
  const selectedDay = validDay(day);
  if (selectedDay) params.set("day", selectedDay);
  return params.size ? `#/calls?${params}` : "#/calls";
}

export function recordsLink({ clientId, sessionId, from = "records", filter = "all", day = null, callFilter = "all", callDay = null, returnSessionId }: {
  clientId?: string | null; sessionId?: string | null; from?: "calls" | "records"; filter?: RecordFilter; day?: string | null;
  callFilter?: CallFilter; callDay?: string | null; returnSessionId?: string | null;
} = {}): string {
  const params = new URLSearchParams();
  if (sessionId) params.set("session", sessionId);
  if (clientId) params.set("client", clientId);
  if (filter !== "all") params.set("filter", filter);
  if (sessionId && from === "calls") {
    params.set("from", from);
    if (callFilter !== "all") params.set("callFilter", callFilter);
    const selectedDay = validDay(callDay);
    if (selectedDay) params.set("callDay", selectedDay);
    if (returnSessionId && returnSessionId !== sessionId) params.set("returnSession", returnSessionId);
  } else {
    const selectedDay = validDay(day);
    if (selectedDay) params.set("day", selectedDay);
  }
  const path = sessionId ? "#/review" : "#/records";
  return params.size ? `${path}?${params}` : path;
}

export function checkinLink(clientId: string): string {
  return `#/checkin?${new URLSearchParams({ client: clientId })}`;
}

export function visitLink({ clientId, sessionId }: { clientId?: string | null; sessionId?: string } = {}): string {
  const params = new URLSearchParams();
  if (clientId) params.set("client", clientId);
  if (sessionId) params.set("session", sessionId);
  return params.size ? `#/visit?${params}` : "#/visit";
}

export function webCallLink(clientId: string): string {
  return `#/call?${new URLSearchParams({ client: clientId })}`;
}
