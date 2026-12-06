import type { DraftEvidence } from "./api";

export const matchesDraftQuote = (ref: DraftEvidence) =>
  ref.quote.trim().length > 0 && ref.turn_text.includes(ref.quote);

export default function RecordDraftEvidence({ refs }: { refs: DraftEvidence[] }) {
  if (refs.length === 0) return null;
  const matched = refs.filter(matchesDraftQuote).length;
  return <details className="draft-evidence">
    <summary>{matched > 0 && `근거 발화 ${matched}건`}
      {matched > 0 && matched < refs.length && " · "}
      {matched < refs.length && "근거 연결 확인 필요"}
      <span className="draft-disclosure-arrow" aria-hidden="true" /></summary>
    <ul aria-label="연결된 어르신 발화">
      {refs.map((ref, index) => {
        const quoteAt = matchesDraftQuote(ref) ? ref.turn_text.indexOf(ref.quote) : -1;
        return <li key={`${ref.session_id}-${ref.fact_index}-${index}`}>
          <div className="draft-quote-source"><strong>어르신</strong>
            <span><time dateTime={ref.observed_on}>{ref.observed_on}</time> · 발화 {ref.turn_index}번</span>
          </div>
          {quoteAt < 0 && <p className="helper">{ref.turn_text
            ? "인용 구절을 확인할 수 없어 저장된 원문을 표시합니다."
            : "이 발화의 원문이 없어요."}</p>}
          {ref.turn_text && <blockquote>{quoteAt < 0 ? ref.turn_text : <>
            {ref.turn_text.slice(0, quoteAt)}<mark>{ref.quote}</mark>{ref.turn_text.slice(quoteAt + ref.quote.length)}
          </>}</blockquote>}
        </li>;
      })}
    </ul>
  </details>;
}
