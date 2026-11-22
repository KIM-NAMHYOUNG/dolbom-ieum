import { useEffect, useState } from "react";
import { apiErrorMessage, apiErrorStatus, type DomainSpec, type Fact, type SessionView, type Turn } from "./api";
import { recordGroups } from "./interviewRecordGroups";
import { getInterviewReview, type InterviewReviewRow } from "./session-review-api";
import { certaintyLabels, formatFactValue, periodLabels } from "./presentation";
import "./session-checklist.css";

export function findEvidenceTurn(session: SessionView, fact: Fact) {
  const quote = fact.evidence_quote?.trim();
  if (!quote || fact.session_id !== session.id) return undefined;
  return session.turns.find((turn) => turn.speaker === "elder" && turn.index === fact.evidence_turn && turn.text.includes(quote));
}

export function TurnText({ turn, quote }: { turn: Turn; quote?: string | null }) {
  const needle = quote?.trim();
  if (!needle) return <>{turn.text}</>;
  const start = turn.text.indexOf(needle);
  if (start < 0) return <>{turn.text}</>;
  return <>{turn.text.slice(0, start)}<mark>{needle}</mark>{turn.text.slice(start + needle.length)}</>;
}

type AnswerRow = Pick<InterviewReviewRow, "id" | "label" | "summary" | "record_status">;

// Older servers expose the original observation sheet but have no interview-review endpoint.
function originalObservations(session: SessionView, domains: DomainSpec[]): AnswerRow[] {
  const rows: AnswerRow[] = [];
  for (const domain of domains) {
    for (const item of domain.items) {
      const id = `${domain.id}-${item.key}`;
      const facts = session.facts.filter(f => f.domain === domain.id && f.item === item.key);
      const start = rows.length;
      for (const [index, fact] of facts.entries()) {
        if (fact.value === null || fact.certainty === "unconfirmed" || !findEvidenceTurn(session, fact)) continue;
        const summary = [periodLabels[fact.period], formatFactValue(item, fact.value)];
        if (fact.certainty === "inferred") summary.push("추정");
        rows.push({ id: `${id}-${index}`, label: item.label, summary: summary.join(" · "), record_status: "recorded" });
      }
      if (rows.length === start && (facts.length || session.extraction === "done")) {
        rows.push({ id, label: item.label, summary: "미기록", record_status: "unrecorded" });
      }
    }
  }
  return rows;
}

type ChecklistProps = {
  session: SessionView;
  domains: DomainSpec[];
  onReady?: (session: SessionView | null) => void;
};

function RecordedAnswers({ session, domains, onReady }: ChecklistProps) {
  const [result, setResult] = useState<{ rows: AnswerRow[]; original?: boolean } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    onReady?.(null);
    getInterviewReview(session.id, controller.signal).then(review => {
      if (controller.signal.aborted) return;
      setResult({ rows: review.rows });
      onReady?.(session);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      if (apiErrorStatus(reason) === 404) {
        setResult({ rows: originalObservations(session, domains), original: true });
        onReady?.(session);
      } else setResult({ error: apiErrorMessage(reason) });
    });
    return () => controller.abort();
  }, [session, domains, attempt, onReady]);

  if (!result) return <p role="status">면담 항목을 불러오고 있어요…</p>;
  if ("error" in result) return <div role="alert">{result.error} <button type="button"
    className="secondary" onClick={() => setAttempt(n => n + 1)}>다시 불러오기</button></div>;
  if (result.rows.length === 0) return <p className="helper">이 면담에 저장된 체크리스트 항목이 없습니다.</p>;
  return <div className="answer-groups">
    {result.original && <p className="helper">이전 양식에 저장된 관찰값 기준입니다.</p>}
    {recordGroups(result.rows).map(group => <div key={group.status}>
      <h3>{group.label} <span>{group.rows.length}개</span></h3>
      {group.rows.length > 0 && <dl className={`answer-items ${group.status}`}>{group.rows.map(row =>
        <div key={row.id}><dt>{row.label}</dt><dd>{row.summary}</dd></div>
      )}</dl>}
    </div>)}
  </div>;
}

export default function SessionChecklist({ session, domains, onShowTurn, onReady }: ChecklistProps & {
  onShowTurn?: (fact: Fact) => void;
}) {
  const catalog = domains.flatMap((domain) => domain.items.map((item) => ({ domain, item })));
  const rows = session.facts.map((fact, index) => {
    const position = catalog.findIndex(({ domain, item }) => domain.id === fact.domain && item.key === fact.item);
    return { fact, index, spec: catalog[position], order: position < 0 ? catalog.length : position };
  }).sort((a, b) => a.order - b.order);
  return <section key={session.id} className="session-checklist" aria-label="안부 체크리스트">
    <h2>안부 체크리스트</h2>
    <RecordedAnswers key={session.id} session={session} domains={domains} onReady={onReady} />
    {rows.length > 0 && <details className="observation-details"><summary>관찰값과 근거 발화 {rows.length}건</summary><div className="checklist-table">
      <div className="checklist-columns" aria-hidden="true">
        <span>확인 항목</span><span>기록값</span><span>확인 정도 · 시기</span><span>발화 근거</span>
      </div>
      <ul className="session-checklist-rows">
      {rows.map(({ fact, index, spec }) => {
        const turn = findEvidenceTurn(session, fact);
        const quote = fact.evidence_quote?.trim();
        const sourceLabel = turn ? "근거 발화" : fact.evidence_turn != null || quote ? "근거 연결 확인 필요" : "근거 발화 없음";
        const value = fact.value === null || !turn ? "미기록" : spec ? formatFactValue(spec.item, fact.value) : String(fact.value);
        const contents = <>
          <span className="checklist-item"><small>{spec?.domain.label ?? domains.find((d) => d.id === fact.domain)?.label ?? fact.domain}</small><strong>{spec?.item.label ?? fact.item}</strong></span>
          <span className="checklist-value">{value}</span>
          <span className="checklist-meta"><span className={`badge certainty-${fact.certainty}`}>{certaintyLabels[fact.certainty]}</span><span>{periodLabels[fact.period]}</span></span>
          <span className="checklist-source">{sourceLabel}</span>
        </>;
        return <li key={`${fact.domain}-${fact.item}-${index}`}>
          {turn ? <details>
            <summary className="checklist-row">{contents}</summary>
            <div className="checklist-utterance">
              <span className="checklist-speaker">어르신 · 대화 {turn.index}번</span>
              <blockquote><TurnText turn={turn} quote={quote} /></blockquote>
              {onShowTurn && <button type="button" className="checklist-context" onClick={() => onShowTurn(fact)}>전체 대화에서 보기</button>}
            </div>
          </details> : <div className="checklist-row">{contents}</div>}
          {turn && <p className="checklist-print-quote">어르신 · 발화 {turn.index}번　“{quote}”</p>}
        </li>;
      })}
      </ul>
    </div></details>}
  </section>;
}
