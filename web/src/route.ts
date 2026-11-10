export type Route =
  | { kind: "home" }
  | { kind: "checkin" }
  | { kind: "staff"; sessionId: string | null }
  | { kind: "voice" };

export function parseRoute(hash: string): Route {
  const [path, query = ""] = hash.replace(/^#/, "").split("?");
  switch (path) {
    case "/checkin": return { kind: "checkin" };
    case "/staff": return { kind: "staff", sessionId: new URLSearchParams(query).get("session") || null };
    case "/voice": return { kind: "voice" };
    default: return { kind: "home" };
  }
}

export function staffLink(sessionId: string): string {
  return `#/staff?${new URLSearchParams({ session: sessionId })}`;
}
