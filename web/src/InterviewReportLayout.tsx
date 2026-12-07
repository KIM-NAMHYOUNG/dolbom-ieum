import type { DomainSpec, SessionView } from "./api";
import { formatStartTime, periodLabels, stateLabels } from "./presentation";
import { findEvidenceTurn } from "./SessionChecklist";

export function InterviewHeading({ session, alias }: { session: SessionView; alias: string }) {
  const labels = { done: "관찰값 정리 완료", pending: "관찰값 정리 중", failed: "관찰값 정리 실패", skipped: "대화 원문 기준", not_started: "관찰값 정리 전" };
  return <header className="interview-heading">
    <div className="interview-masthead">
      <div className="interview-letterhead">
        <strong>돌봄이음</strong>
        <div className="interview-states">
          <span className={`badge state-${session.state}`}>{stateLabels[session.state]}</span>
          {session.id.startsWith("demo-") && <span className="badge">모의 기록</span>}
        </div>
      </div>
      <div className="interview-title"><h1>안부 면담 결과지</h1></div>
      <p className="interview-summary">{labels[session.extraction]}
        {session.facts.length > 0 && <> · 관찰값 {session.facts.length}건</>}
        {session.state === "escalated" && <> · 응급 안내로 면담을 마쳤습니다.</>}
      </p>
    </div>
    <dl className="interview-meta">
      <div><dt>대상자</dt><dd>{alias}</dd></div>
      <div><dt>면담 진행</dt><dd>{session.interviewer ?? "돌봄이음 AI"}</dd></div>
      <div><dt>시작 시각</dt><dd>{session.started_at ? <time dateTime={session.started_at}>{formatStartTime(session.started_at)}</time> : "시작 시각 미기록"}</dd></div>
      <div><dt>종료 시각</dt><dd>{session.ended_at ? <time dateTime={session.ended_at}>{formatStartTime(session.ended_at)}</time>
        : session.state === "in_progress" ? "진행 중" : "종료 시각 미기록"}</dd></div>
    </dl>
  </header>;
}

export function InterviewFollowup({ session, domains }: { session: SessionView; domains: DomainSpec[] }) {
  if (session.extraction !== "done" || session.facts.length === 0) return null;
  const items = new Set<string>();
  for (const fact of session.facts) {
    const source = findEvidenceTurn(session, fact);
    if (fact.certainty === "confirmed" && fact.value !== null && source) continue;
    const domain = domains.find(({ id }) => id === fact.domain);
    const item = domain?.items.find(({ key }) => key === fact.item);
    const issue = fact.certainty === "unconfirmed" || fact.value === null ? "답변 미확인"
      : !source ? "원문 대조 필요" : "추정 내용 재확인";
    items.add(`${item?.label ?? fact.item} · ${periodLabels[fact.period]} · ${issue}`);
  }
  if (!items.size) return null;
  return <section className="interview-followup">
    <h2>다음 면담에서 확인할 내용</h2>
    <ul>{Array.from(items, (item) => <li key={item}>{item}</li>)}</ul>
  </section>;
}
