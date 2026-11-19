export type Route =
  | { kind: "home" }
  | { kind: "checkin"; clientId: string | null }
  | { kind: "call"; clientId: string | null; view?: "booking" }
  | { kind: "staff"; sessionId: string | null; view?: "clients" }
  | { kind: "calls" | "records"; clientId: string | null; pending: boolean }
  | { kind: "review"; sessionId: string | null; clientId: string | null; from: "calls" | "records"; pending: boolean }
  | { kind: "report"; sessionId: string | null }
  | { kind: "voice" };

export function parseRoute(hash: string): Route {
  const [path, query = ""] = hash.replace(/^#/, "").split("?");
  const params = new URLSearchParams(query);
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
        ? { kind: "staff", sessionId, view: "clients" }
        : { kind: "staff", sessionId };
    }
    case "/calls":
    case "/records": return {
      kind: path === "/calls" ? "calls" : "records",
      clientId: params.get("client") || null, pending: params.get("pending") === "1",
    };
    case "/review": return {
      kind: "review", sessionId: params.get("session") || null, clientId: params.get("client") || null,
      from: params.get("from") === "calls" ? "calls" : "records", pending: params.get("pending") === "1",
    };
    case "/report": return { kind: "report", sessionId: params.get("session") || null };
    case "/voice": return { kind: "voice" };
    default: return { kind: "home" };
  }
}

export function staffLink(sessionId: string): string {
  return `#/staff?${new URLSearchParams({ session: sessionId })}`;
}

export function reportLink(sessionId: string): string {
  return `#/report?${new URLSearchParams({ session: sessionId })}`;
}

export function reviewLink(sessionId: string, clientId?: string | null, from: "calls" | "records" = "records", pending = false): string {
  const params = new URLSearchParams({ session: sessionId });
  if (clientId) params.set("client", clientId);
  if (from === "calls") params.set("from", from);
  if (pending) params.set("pending", "1");
  return `#/review?${params}`;
}

export function historyLink(kind: "calls" | "records", clientId?: string | null, pending = false): string {
  const params = new URLSearchParams();
  if (clientId) params.set("client", clientId);
  if (pending) params.set("pending", "1");
  return params.size ? `#/${kind}?${params}` : `#/${kind}`;
}

export function checkinLink(clientId: string): string {
  return `#/checkin?${new URLSearchParams({ client: clientId })}`;
}

export function webCallLink(clientId: string): string {
  return `#/call?${new URLSearchParams({ client: clientId })}`;
}
