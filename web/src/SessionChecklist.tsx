import type { DomainSpec, Fact, SessionView, Turn } from "./api";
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

export default function SessionChecklist({ session, domains, onShowTurn }: {
  session: SessionView;
  domains: DomainSpec[];
  onShowTurn?: (fact: Fact) => void;
}) {
  const catalog = domains.flatMap((domain) => domain.items.map((item) => ({ domain, item })));
  const rows = session.facts.map((fact, index) => {
    const position = catalog.findIndex(({ domain, item }) => domain.id === fact.domain && item.key === fact.item);
    return { fact, index, spec: catalog[position], order: position < 0 ? catalog.length : position };
  }).sort((a, b) => a.order - b.order);
  const missing = catalog.filter(({ domain, item }) => !rows.some(({ fact }) => fact.domain === domain.id && fact.item === item.key));

  return <section key={session.id} className="session-checklist" aria-label="안부 체크리스트">
    <h2>안부 체크리스트</h2>
    {rows.length === 0 && <p className="helper">{session.extraction === "pending" ? "대화에서 항목을 정리하고 있어요…" : "이 안부에 정리된 항목이 없어요."}</p>}
    {rows.length > 0 && <div className="checklist-table">
      <div className="checklist-columns" aria-hidden="true">
        <span>확인 항목</span><span>기록값</span><span>확인 정도 · 시기</span><span>발화 근거</span>
      </div>
      <ul className="session-checklist-rows">
      {rows.map(({ fact, index, spec }) => {
        const turn = findEvidenceTurn(session, fact);
        const quote = fact.evidence_quote?.trim();
        const sourceLabel = turn ? "근거 발화" : fact.evidence_turn != null || quote ? "근거 연결 확인 필요" : "근거 발화 없음";
        const value = fact.value === null ? "값 확인 필요" : spec ? formatFactValue(spec.item, fact.value) : String(fact.value);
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
    </div>}
    {session.extraction === "done" && missing.length > 0 && <details className="checklist-missing">
      <summary>이번 안부에 기록이 없는 항목 {missing.length}개</summary>
      <ul>{missing.map(({ domain, item }) => <li key={`${domain.id}-${item.key}`}><span>{domain.label}</span> {item.label}</li>)}</ul>
    </details>}
  </section>;
}
