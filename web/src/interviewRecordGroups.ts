import type { InterviewReviewRow } from "./session-review-api";

export function recordGroups<T extends Pick<InterviewReviewRow, "record_status">>(rows: T[]) {
  return [
    { status: "recorded", label: "기록됨", rows: rows.filter(row => row.record_status === "recorded") },
    { status: "unrecorded", label: "미기록", rows: rows.filter(row => row.record_status === "unrecorded") },
  ] as const;
}
