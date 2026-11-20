export type DeskRange = "all" | "pending" | "approved";

function paramsOf(hash: string) {
  return new URLSearchParams(hash.replace(/^#/, "").split("?")[1] ?? "");
}

export function rangeFromHash(hash: string): DeskRange {
  const params = paramsOf(hash);
  if (params.get("pending") === "1") return "pending";
  if (params.get("range") === "approved") return "approved";
  return "all";
}

function query(clientId: string | null, range: DeskRange, extra?: Record<string, string>) {
  const params = new URLSearchParams(extra);
  if (clientId) params.set("client", clientId);
  if (range === "pending") params.set("pending", "1");
  if (range === "approved") params.set("range", "approved");
  return params.toString();
}

export function listHash(kind: "calls" | "records", clientId: string | null, range: DeskRange) {
  const q = query(clientId, range);
  return q ? `#/${kind}?${q}` : `#/${kind}`;
}

export function openHash(sessionId: string, clientId: string | null, from: "calls" | "records", range: DeskRange) {
  const extra: Record<string, string> = { session: sessionId };
  if (from === "calls") extra.from = "calls";
  const q = query(clientId, range, extra);
  return `#/review?${q}`;
}
