import { useEffect, useRef, useState } from "react";
import { apiErrorMessage, getQuestionBank } from "./api";
import type { QuestionBank, SessionView } from "./api";
import "./question-bank.css";

const periods: Record<string, string> = { today: "오늘", since_last: "지난 안부 이후", earlier: "그 이전" };
function sourceLink(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch { return null; }
}

export default function QuestionBankPanel({ askedQuestions = [] }: { askedQuestions?: SessionView['asked_questions'] }) {
  const [bank, setBank] = useState<QuestionBank | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [domain, setDomain] = useState("");
  const [usedOnly, setUsedOnly] = useState(false);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  async function load() {
    if (operation.current) return;
    const controller = new AbortController(); operation.current = controller;
    setLoading(true); setError(null);
    try {
      const result = await getQuestionBank(controller.signal);
      if (!controller.signal.aborted) setBank(result);
    } catch (reason) {
      if (!controller.signal.aborted) setError(apiErrorMessage(reason));
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  const domains = [...new Map(bank?.questions.map((question) => [question.domain, question.domain_label]) ?? []).entries()];
  const currentAsked = new Set(askedQuestions.filter((question) => question.version === bank?.version).map((question) => question.id));
  const questions = bank?.questions.filter((question) => (!domain || question.domain === domain)
    && (!usedOnly || askedQuestions.length === 0 || currentAsked.has(question.id))) ?? [];
  const sources = new Map(bank?.sources.map((source) => [source.id, source]) ?? []);

  return <section className="question-bank" aria-label="안부 질문과 출처">
    <h2>안부 질문과 출처</h2>
    <details onToggle={(event) => { if (event.currentTarget.open && !bank && !loading) void load(); }}>
      <summary>질문 목록과 참고 자료 확인하기</summary>
      {loading && <p role="status">질문과 출처를 불러오고 있어요…</p>}
      {error && <div><p role="alert">{error}</p><button type="button" className="secondary" disabled={loading} onClick={() => void load()}>질문 목록 다시 불러오기</button></div>}
      {bank && <>
        <p className="question-bank-notice">{bank.notice}</p>
        <p className="helper">질문 목록 버전 {bank.version}</p>
        {askedQuestions.length > 0 ? <>
          <label><input type="checkbox" checked={usedOnly} onChange={(event) => setUsedOnly(event.target.checked)} /> 선택한 안부에서 참조한 질문만 보기</label>
          {currentAsked.size === 0 && <p className="helper">선택한 안부의 질문표 버전이 달라요. 현재 질문표의 출처를 과거 기록에 소급 적용하지 않습니다.</p>}
        </> : <p className="helper">선택한 안부에 질문표 버전이 기록되기 전의 자료이거나 아직 영역 질문을 시작하지 않았어요. 전체 질문 목록을 확인할 수 있어요.</p>}
        <label htmlFor="question-bank-domain">질문 영역</label>
        <select id="question-bank-domain" value={domain} onChange={(event) => setDomain(event.target.value)}>
          <option value="">전체 영역</option>
          {domains.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <p role="status">{questions.length}개 질문</p>
        {questions.length === 0 ? <p>이 영역에 등록된 질문이 없어요.</p> : <ol className="question-bank-list">
          {questions.map((question) => <li key={question.id}>
            <article>
              <div className="badge-list"><span className="badge">{question.domain_label}</span><span className="question-bank-id">문항 {question.id}</span></div>
              {currentAsked.has(question.id) && <p className="helper">선택한 안부에서 참조한 문항</p>}
              <h3>{question.label}</h3>
              <p className="question-bank-text">{question.text}</p>
              <dl><dt>관찰 기간</dt><dd>{periods[question.period] ?? question.period}</dd><dt>응답 형식</dt><dd>{question.answer_format}</dd></dl>
              <details className="question-bank-reference">
                <summary>출처와 재구성 설명 {question.refs.length}건</summary>
                <p className="helper">{question.reference_kind}</p>
                {question.refs.length === 0 ? <p>별도로 연결된 참고 자료가 없어요.</p> : <ol>
                  {question.refs.map((ref, index) => {
                    const source = sources.get(ref.source_id);
                    const href = source ? sourceLink(source.url) : null;
                    return <li key={`${ref.source_id}-${index}`}>
                      {source ? <><p>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{source.title}</a> : source.title}</p><p className="helper">{source.publisher} · {source.year}년</p></> : <p>참고 자료 {ref.source_id}</p>}
                      <p><strong>참고 위치: </strong>{ref.locator}</p>
                      <p>{ref.note}</p>
                    </li>;
                  })}
                </ol>}
              </details>
            </article>
          </li>)}
        </ol>}
        <details className="question-bank-sources"><summary>참고 자료 전체 {bank.sources.length}개</summary>
          <ul>{bank.sources.map((source) => {
            const href = sourceLink(source.url);
            return <li key={source.id}>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{source.title}</a> : source.title}<p className="helper">{source.publisher} · {source.year}년</p></li>;
          })}</ul>
        </details>
      </>}
    </details>
  </section>;
}
