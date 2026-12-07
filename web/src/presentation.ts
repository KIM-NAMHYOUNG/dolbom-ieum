import type { Alert, Certainty, DomainItem, Extraction, Fact, Period, SessionState, SessionView, Severity } from "./api";

export const stateLabels: Record<SessionState, string> = {
  in_progress: "진행 중", completed: "완료", stopped: "중간 종료", escalated: "응급 안내", no_answer: "무응답", scheduled: "예정",
};
export const severityLabels: Record<Severity, string> = { urgent: "긴급", warning: "경고", watch: "주의" };
export const sourceLabels: Record<Alert["source"], string> = { emergency_rule: "응급 규칙", change_rule: "변화 규칙", no_answer: "무응답" };
export const emergencyLabels: Record<string, string> = {
  physical: "신체 응급 표현", self_harm_attempt: "자해 시도 표현", self_harm: "자살·자해 생각 표현", abuse: "학대 의심 표현",
};
export const emergencyHotlines: Record<string, string> = { physical: "119", self_harm_attempt: "119", self_harm: "109", abuse: "1577-1389" };
export const alertStatusLabels: Record<Alert["status"], string> = { new: "새 알림", acknowledged: "확인", resolved: "조치 완료" };
export const certaintyLabels: Record<Certainty, string> = { confirmed: "확인", inferred: "추정", unconfirmed: "미확인" };
export const periodLabels: Record<Period, string> = { today: "오늘", since_last: "지난 안부 이후", earlier: "그 전" };

export function formatFactValue(item: DomainItem, value: Fact["value"]): string {
  if (value === null) return "묻지 못함";
  switch (item.kind) {
    case "count": return `${value}${item.unit}`;
    case "scale": {
      const anchor = item.anchors[String(value)];
      return `${value}${anchor ? ` (${anchor})` : ""}`;
    }
    case "bool": return value ? "예" : "아니요";
    case "choice": return String(value);
    default: { const exhaustive: never = item; return exhaustive; }
  }
}

const koreanDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
});
export function formatStartTime(value: string | null): string {
  return value === null ? "시작 전" : koreanDate.format(new Date(value));
}

const extractionLabels: Record<Exclude<Extraction, "done" | "failed" | "skipped">, string> = {
  not_started: "대화가 끝나면 내용을 정리해요.", pending: "대화를 정리하고 있어요…",
};
export function extractionMessage(session: SessionView): string | null {
  switch (session.extraction) {
    case "done": return `검사에서 버린 사실 ${session.rejected_facts}건`;
    case "skipped": case "failed": return session.extraction_note;
    case "not_started": case "pending": return extractionLabels[session.extraction];
    default: { const exhaustive: never = session.extraction; return exhaustive; }
  }
}
