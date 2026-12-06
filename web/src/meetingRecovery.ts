import type { MeetingDraft } from "./api";

export interface MeetingRecovery {
  meeting_id: string; record_id: string; source_revision: number; meeting_revision: number;
  sentence_ids: string[]; staff_notes: string; service_review_options: string[]; saved_at: number;
}
const prefix = "dolbom-meeting-edit:";
const lifetime = 8 * 60 * 60 * 1000;
const textList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

export function readMeetingRecovery(recordId: string): MeetingRecovery | null {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(prefix + recordId) ?? "null");
    if (raw === null || typeof raw !== "object") return null;
    const v = raw as Record<string, unknown>;
    if (typeof v.meeting_id !== "string" || v.record_id !== recordId || typeof v.source_revision !== "number"
      || typeof v.meeting_revision !== "number" || typeof v.saved_at !== "number" || typeof v.staff_notes !== "string"
      || !textList(v.sentence_ids) || !textList(v.service_review_options)) return null;
    return v as unknown as MeetingRecovery;
  } catch { return null; }
}

export function canRestoreMeeting(entry: MeetingRecovery, sourceRevision: number, saved: MeetingDraft[], now = Date.now()): boolean {
  const meeting = saved.find(({ id }) => id === entry.meeting_id);
  return now >= entry.saved_at && now - entry.saved_at <= lifetime && entry.source_revision === sourceRevision
    && meeting !== undefined && !meeting.source_outdated && meeting.source_revision === entry.source_revision
    && meeting.revision === entry.meeting_revision && entry.sentence_ids.length > 0
    && new Set(entry.sentence_ids).size === entry.sentence_ids.length
    && entry.staff_notes.length <= 6000 && entry.service_review_options.length >= 1
    && entry.service_review_options.length <= 20 && entry.service_review_options.every((text) => text.length <= 2000);
}

export function writeMeetingRecovery(entry: MeetingRecovery): void {
  try { sessionStorage.setItem(prefix + entry.record_id, JSON.stringify(entry)); } catch { /* Editing still works without tab storage. */ }
}

export function clearMeetingRecovery(recordId: string): void {
  try { sessionStorage.removeItem(prefix + recordId); } catch { /* Storage may be disabled by the browser. */ }
}
