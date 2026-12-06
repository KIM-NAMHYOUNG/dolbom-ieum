import { useEffect, useId, useRef, useState } from "react";
import { apiErrorMessage, apiErrorStatus, correctFact, getFactReview, getSession } from "./api";
import type { Certainty, DomainSpec, FactReviewState, Period, SessionView } from "./api";
import { certaintyLabels, formatFactValue, formatStartTime, periodLabels } from "./presentation";
import "./fact-review.css";

export default function FactReviewPanel({ session, domains, onUpdate, readOnly = false }: {
  session: SessionView; domains: DomainSpec[]; onUpdate: (session: SessionView) => void;
  readOnly?: boolean;
}) {
  const fieldId = useId();
  const [review, setReview] = useState<FactReviewState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);
  const [index, setIndex] = useState(0);
  const [value, setValue] = useState("");
  const [certainty, setCertainty] = useState<Certainty>("unconfirmed");
  const [period, setPeriod] = useState<Period>("since_last");
  const [turn, setTurn] = useState("");
  const [quote, setQuote] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [editFingerprint, setEditFingerprint] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const fact = session.facts[index];
  const domain = domains.find((domain) => domain.id === fact?.domain);
  const item = domain?.items.find((item) => item.key === fact?.item);
  const elderTurns = session.turns.filter((entry) => entry.speaker === "elder");
  const evidence = elderTurns.find((entry) => String(entry.index) === turn);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setReview(null); setError(null);
    void getFactReview(session.id, controller.signal).then((state) => {
      if (controller.signal.aborted) return;
      if (JSON.stringify(state.facts) !== JSON.stringify(session.facts)) {
        setStale(true); setError("정리 내용이 다른 곳에서 바뀌었어요. 최신 안부를 불러온 뒤 다시 확인해 주세요.");
      } else { setReview(state); setStale(false); }
    }).catch((reason) => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [session.id, session.facts, retry]);
  useEffect(() => () => operation.current?.abort(), []);

  function choose(nextIndex: number) {
    if (stale) return;
    const selected = session.facts[nextIndex];
    if (!selected) return;
    setIndex(nextIndex); setValue(selected.value === null ? "" : String(selected.value));
    setCertainty(selected.certainty); setPeriod(selected.period);
    setTurn(selected.evidence_turn === null ? "" : String(selected.evidence_turn));
    setQuote(selected.evidence_quote ?? ""); setReason(""); setError(null);
    setEditFingerprint(review?.fingerprint ?? null);
  }

  async function reloadSession() {
    if (saving || (editing && !window.confirm("작성 중인 정정을 취소하고 최신 안부를 불러올까요?"))) return;
    const controller = new AbortController(); operation.current = controller;
    setLoading(true); setError(null);
    try {
      const latest = await getSession({ sessionId: session.id, signal: controller.signal });
      if (!controller.signal.aborted) {
        setEditing(false); setEditFingerprint(null); setStale(false); onUpdate(latest); setRetry((n) => n + 1);
      }
    } catch (reason) { if (!controller.signal.aborted) { setError(apiErrorMessage(reason)); setLoading(false); } }
    finally { if (operation.current === controller) operation.current = null; }
  }

  async function save() {
    if (!fact || !item || !review || !editFingerprint || stale || saving || !reason.trim()) return;
    const controller = new AbortController();
    operation.current = controller; setSaving(true); setError(null); setNotice("");
    try {
      const nextValue = certainty === "unconfirmed" ? null
        : item.kind === "bool" ? value === "true" : item.kind === "count" || item.kind === "scale" ? Number(value) : value;
      const updated = await correctFact(session.id, editFingerprint, index, {
        domain: fact.domain, item: fact.item, value: nextValue, certainty, period,
        evidence_turn: turn === "" ? null : Number(turn), evidence_quote: quote.trim() || null,
      }, reason.trim(), controller.signal);
      if (controller.signal.aborted) return;
      setEditing(false); setNotice("정정 내용과 이전 값, 사유를 저장했어요. 기존 승인 기록은 보존됩니다.");
      onUpdate(updated);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(apiErrorMessage(reason));
        if (apiErrorStatus(reason) === 409) setStale(true);
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  if (session.extraction !== "done" || session.facts.length === 0) return null;
  if (readOnly) return <section className="interview-review" aria-label="담당자 정정 기록">
    <h2>담당자 정정 기록</h2>
    {loading && <p role="status">정정 기록을 불러오고 있어요…</p>}
    {error && <><p role="alert">{error}</p><button type="button" className="secondary" onClick={() => void reloadSession()}>정정 기록 다시 확인</button></>}
    {review && !error && (review.reviews.length ? <ul>{review.reviews.map((entry) => {
      const item = domains.find((domain) => domain.id === entry.replacement.domain)?.items.find((item) => item.key === entry.replacement.item);
      return <li key={entry.id}><strong>{item?.label ?? entry.replacement.item}</strong>
        <time dateTime={entry.reviewed_at}>{formatStartTime(entry.reviewed_at)}</time><p>정정 사유 · {entry.reason}</p></li>;
    })}</ul> : <p>저장된 담당자 정정 기록이 없습니다.</p>)}
  </section>;
  return <section className="fact-review" aria-label="정리 내용 정정">
    <div className="review-heading">
      <h2>정리 내용 정정</h2>
      {!editing && <button type="button" className="secondary" disabled={loading || !review || stale} onClick={() => { choose(index); setEditing(true); }}>내용 정정하기</button>}
    </div>
    {loading && <p role="status">정정 이력을 확인하고 있어요…</p>}
    {error && <div><p role="alert">{error}</p><button type="button" className="secondary" disabled={saving} onClick={() => void reloadSession()}>최신 안부 불러오기</button></div>}
    {notice && <p role="status">{notice}</p>}
    {editing && <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <fieldset disabled={saving}>
        <legend>원문 확인 후 정정</legend>
        <label htmlFor={`${fieldId}-item`}>정정할 항목</label>
        <select id={`${fieldId}-item`} value={index} onChange={(event) => choose(Number(event.target.value))}>
          {session.facts.map((entry, n) => {
            const domain = domains.find((d) => d.id === entry.domain);
            const name = domain?.items.find((i) => i.key === entry.item)?.label ?? entry.item;
            return <option key={n} value={n}>{domain?.label ?? entry.domain} · {name} ({periodLabels[entry.period]} · {certaintyLabels[entry.certainty]}{entry.evidence_turn !== null && ` · 대화 ${entry.evidence_turn}번`})</option>;
          })}
        </select>
        <label htmlFor={`${fieldId}-certainty`}>확인 정도</label>
        <select id={`${fieldId}-certainty`} value={certainty} onChange={(event) => setCertainty(event.target.value as Certainty)}>
          <option value="confirmed">확인된 내용</option><option value="inferred">추정한 내용</option><option value="unconfirmed">미확인으로 남기기</option>
        </select>
        {certainty !== "unconfirmed" && item && <>
          <label htmlFor={`${fieldId}-value`}>정정할 값</label>
          {item.kind === "count" ? <input id={`${fieldId}-value`} type="number" required min={item.min} max={item.max} step={1} value={value} onChange={(e) => setValue(e.target.value)} />
            : <select id={`${fieldId}-value`} required value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">값을 선택해 주세요</option>
              {item.kind === "bool" ? <><option value="true">예</option><option value="false">아니요</option></>
                : item.kind === "choice" ? item.options.map((option) => <option key={option}>{option}</option>)
                  : Object.entries(item.anchors).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>}
        </>}
        <label htmlFor={`${fieldId}-period`}>어느 때의 말씀인가요?</label>
        <select id={`${fieldId}-period`} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="today">오늘</option><option value="since_last">지난 안부 이후</option><option value="earlier">그 이전</option>
        </select>
        <label htmlFor={`${fieldId}-turn`}>근거가 되는 어르신 말씀</label>
        <select id={`${fieldId}-turn`} value={turn} required={certainty !== "unconfirmed"} onChange={(e) => {
          setTurn(e.target.value); setQuote(elderTurns.find((t) => String(t.index) === e.target.value)?.text ?? "");
        }}><option value="">근거 없음 · 미확인일 때만 선택</option>{elderTurns.map((entry) => <option key={entry.index} value={entry.index}>{entry.index}번 · {entry.text}</option>)}</select>
        {evidence && <blockquote>{evidence.text}</blockquote>}
        <label htmlFor={`${fieldId}-quote`}>원문에서 그대로 인용할 부분</label>
        <textarea id={`${fieldId}-quote`} value={quote} maxLength={500} required={certainty !== "unconfirmed" || turn !== ""} rows={3} onChange={(e) => setQuote(e.target.value)} />
        <label htmlFor={`${fieldId}-reason`}>정정 사유</label>
        <textarea id={`${fieldId}-reason`} value={reason} required maxLength={1000} rows={2} onChange={(e) => setReason(e.target.value)} />
        <p className="helper">변화 알림을 다시 확인하며, 기존 기록은 최신 안부로 새 초안을 만들어 반영할 수 있습니다.</p>
        <div className="draft-actions"><button type="submit" className="secondary" disabled={saving || loading || stale || !review || !editFingerprint || !reason.trim()}>{saving ? "정정 내용을 저장하고 있어요…" : "정정 내용 저장"}</button>
          <button type="button" className="secondary" onClick={() => { setEditing(false); setError(null); }}>정정 취소</button></div>
      </fieldset>
    </form>}
    {review && review.reviews.length > 0 && <details><summary>담당자 정정 이력 {review.reviews.length}건</summary><ol>{review.reviews.map((entry) => {
      const spec = domains.find((d) => d.id === entry.original.domain)?.items.find((i) => i.key === entry.original.item);
      const display = (fact: typeof entry.original) => `${fact.value === null ? "값 확인 필요" : spec ? formatFactValue(spec, fact.value) : String(fact.value)} · ${certaintyLabels[fact.certainty]} · ${periodLabels[fact.period]}`;
      return <li key={entry.id}><strong>{spec?.label ?? entry.original.item}</strong><p>이전: {display(entry.original)}</p><p>정정: {display(entry.replacement)}</p><p>사유: {entry.reason}</p><p>{formatStartTime(entry.reviewed_at)}</p></li>;
    })}</ol></details>}
  </section>;
}
