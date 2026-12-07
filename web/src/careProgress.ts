import type { Alert, SupportPlan } from "./api";
import type { CareRow } from "./care-api";

export function dueStatus({ row, today }: { row: Pick<CareRow, "due">; today: string }): { late: boolean; text: string } {
  if (!row.due) return { late: false, text: "정해진 기한 없음" };
  const days = Math.round((Date.parse(row.due) - Date.parse(today)) / 86_400_000);
  if (days < 0) return { late: true, text: `기한 ${-days}일 지남` };
  return { late: false, text: days === 0 ? "오늘까지" : `${days}일 남음` };
}

/** What a dispatcher asks for, from the support plan and the person's own words. */
export function emergencyBrief({ alert, plan, label }: { alert: Alert; plan: SupportPlan; label: string }): string {
  const { client, medications } = plan;
  const list = (values: string[]) => values.length ? values.join(", ") : "등록된 내용 없음";
  return [
    `대상자: ${client.alias} (${[client.age_band, client.living].filter(Boolean).join(", ")})`,
    `상황: ${label}`,
    `하신 말씀: ${alert.evidence_quotes.map(quote => `"${quote}"`).join(" ") || "기록된 말씀 없음"}`,
    `드시는 약: ${list(medications.map(({ name, schedule }) => `${name} (${schedule})`))}`,
    `평소 움직임: ${list(Object.entries(client.baseline_adl).map(([activity, level]) => `${activity} ${level}`))}`,
    "주소와 연락처: 기관 명부에서 확인",
  ].join("\n");
}
