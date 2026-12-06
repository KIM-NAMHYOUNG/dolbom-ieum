const recoveryLifetime = 8 * 60 * 60 * 1000;
const maxRecoveryBytes = 512_000;

export interface DraftRecovery {
  clientId: string;
  draftId: string;
  revision: number;
  savedAt: number;
  edits: Record<string, string>;
}
export interface CheckinRecovery { clientId: string; sessionId: string; savedAt: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}
function recent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
    && value <= Date.now() && Date.now() - value < recoveryLifetime;
}
function read(key: string): Record<string, unknown> | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    if (raw.length > maxRecoveryBytes) { sessionStorage.removeItem(key); return null; }
    const value: unknown = JSON.parse(raw);
    if (isRecord(value) && value.version === 1 && recent(value.savedAt)) return value;
    sessionStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in a private or restricted browser session.
  }
  return null;
}
function write(key: string, value: DraftRecovery | CheckinRecovery | null): boolean {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({ version: 1, ...value }));
    return true;
  } catch {
    return false;
  }
}

const draftKey = (clientId: string) => `dolbom:draft-edits:${clientId}`;
const checkinKey = "dolbom:current-checkin";

export function readDraftRecovery(clientId: string): DraftRecovery | null {
  const value = read(draftKey(clientId));
  if (!value || value.clientId !== clientId || !identifier(value.draftId)
    || !Number.isInteger(value.revision) || (value.revision as number) < 1 || !isRecord(value.edits)) return null;
  const entries = Object.entries(value.edits);
  if (entries.length === 0 || entries.length > 200
    || entries.some(([id, text]) => !identifier(id) || typeof text !== "string" || text.length > 2000)) return null;
  return { clientId, draftId: value.draftId, revision: value.revision as number,
    savedAt: value.savedAt as number, edits: Object.fromEntries(entries) as Record<string, string> };
}
export function saveDraftRecovery(value: DraftRecovery): boolean {
  return write(draftKey(value.clientId), value);
}
export function clearDraftRecovery(clientId: string, draftId?: string, revision?: number): boolean {
  const existing = readDraftRecovery(clientId);
  if (existing && ((draftId && existing.draftId !== draftId) || (revision && existing.revision !== revision))) return true;
  return write(draftKey(clientId), null);
}
export function readCheckinRecovery(): CheckinRecovery | null {
  const value = read(checkinKey);
  if (!value || !identifier(value.clientId) || !identifier(value.sessionId)) return null;
  return { clientId: value.clientId, sessionId: value.sessionId, savedAt: value.savedAt as number };
}
export function saveCheckinRecovery(clientId: string, sessionId: string): boolean {
  return write(checkinKey, { clientId, sessionId, savedAt: Date.now() });
}
export function clearCheckinRecovery(sessionId?: string): boolean {
  const existing = readCheckinRecovery();
  if (existing && sessionId && existing.sessionId !== sessionId) return true;
  return write(checkinKey, null);
}
