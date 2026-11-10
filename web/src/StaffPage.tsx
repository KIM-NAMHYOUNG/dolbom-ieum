import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorMessage, getClientSessions, getClients, getDomains, getSession } from "./api";
import type { Alert, DomainSpec, SessionView, SupportPlan, Turn } from "./api";
import { alertStatusLabels, certaintyLabels, extractionMessage, formatFactValue, formatStartTime, periodLabels, severityLabels, sourceLabels, stateLabels } from "./presentation";
import { staffLink } from "./route";

type StaffData =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "empty" }
  | { kind: "ready"; plans: SupportPlan[]; plan: SupportPlan; domains: DomainSpec[]; sessions: SessionView[]; selected: SessionView | null };

export default function StaffPage({ sessionId }: { sessionId: string | null }) {
  const [clientId, setClientId] = useState<string | null>(null);
  const [data, setData] = useState<StaffData>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData({ kind: "loading" });
    async function load() {
      try {
        const [plans, domains, requested] = await Promise.all([
          getClients(controller.signal), getDomains(controller.signal),
          sessionId ? getSession({ sessionId, signal: controller.signal }) : Promise.resolve(null),
        ]);
        if (controller.signal.aborted) return;
        const targetClient = requested?.client_id ?? clientId;
        const plan = targetClient ? plans.find((plan) => plan.client.id === targetClient) : plans[0];
        if (!plan) {
          setData(plans.length === 0 && !requested ? { kind: "empty" } : { kind: "error", message: "찾을 수 없어요." });
          return;
        }
        const sessions = await getClientSessions({ clientId: plan.client.id, signal: controller.signal });
        if (!controller.signal.aborted) setData({ kind: "ready", plans, domains, plan, sessions, selected: requested ?? sessions[0] ?? null });
      } catch (error) {
        if (!controller.signal.aborted) setData({ kind: "error", message: apiErrorMessage(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [clientId, sessionId, retry]);

  const updateSession = useCallback((session: SessionView) => {
    setData((current) => current.kind === "ready" && current.selected?.id === session.id
      ? { ...current, selected: session, sessions: current.sessions.map((entry) => entry.id === session.id ? session : entry) }
      : current);
  }, []);

  return <>
    <div className="safety-banner">알림함은 실시간 호출이 아니에요. 응급 상황은 119에 직접 연락해야 해요.</div>
    <main className="staff-page">
      <header><p className="eyebrow">돌봄이음</p><h1>담당자 화면</h1><p>안부에서 확인한 사실과 대화의 근거를 함께 살펴요.</p></header>
      {data.kind === "loading" && <p role="status">안부 기록을 불러오고 있어요…</p>}
      {data.kind === "error" && <section><p role="alert">{data.message}</p><button className="secondary" onClick={() => setRetry((v) => v + 1)}>다시 불러오기</button></section>}
      {data.kind === "empty" && <p>등록된 대상자가 없어요.</p>}
      {data.kind === "ready" && <>
        <section className="client-panel" aria-label="대상자 지원 계획">
          <label htmlFor="staff-client">대상자</label>
          <select id="staff-client" value={data.plan.client.id} onChange={(event) => { setClientId(event.target.value); window.location.hash = "/staff"; }}>
            {data.plans.map((plan) => <option key={plan.client.id} value={plan.client.id}>{plan.client.alias}</option>)}
          </select>
          <h2>{data.plan.client.alias}</h2>
          <p>{data.plan.client.age_band} · {data.plan.client.living}</p>
          <div className="plan-grid">
            <div><h3>돌봄 목표</h3><ul>{data.plan.goals.map((goal) => <li key={goal}>{goal}</li>)}</ul></div>
            <div><h3>연계 서비스</h3><ul>{data.plan.services.map((service, index) => <li key={index}>{service.kind} 주 {service.per_week}회</li>)}</ul></div>
          </div>
          <h3>중점 영역</h3>
          <div className="badge-list">{data.plan.focus_domains.map((id) => <span className="badge" key={id}>{data.domains.find((domain) => domain.id === id)?.label ?? id}</span>)}</div>
        </section>
        <section aria-label="안부 목록">
          <h2>안부 기록</h2>
          {data.sessions.length === 0 ? <p>아직 안부 기록이 없어요.</p> : <ul className="session-list">
            {data.sessions.map((session) => <li key={session.id}>
              <a href={staffLink(session.id)} aria-current={data.selected?.id === session.id ? "true" : undefined}>
                <span>{formatStartTime(session.started_at)}</span><span className={`badge state-${session.state}`}>{stateLabels[session.state]}</span><span>알림 {session.alerts.length}건</span>
              </a>
            </li>)}
          </ul>}
        </section>
        {data.selected && <SessionDetail key={data.selected.id} session={data.selected} domains={data.domains} onUpdate={updateSession} />}
      </>}
    </main>
  </>;
}

function AlertCard({ alert }: { alert: Alert }) {
  return <article className={`alert-card severity-${alert.severity}`}>
    <div className="badge-list"><span className={`badge severity-${alert.severity}`}>{severityLabels[alert.severity]}</span><span>{sourceLabels[alert.source]}</span><span className="badge">{alertStatusLabels[alert.status]}</span></div>
    {alert.evidence_quotes.map((quote, index) => <blockquote key={index}>“{quote}”</blockquote>)}
  </article>;
}

function TurnText({ turn, quote }: { turn: Turn; quote: string | null }) {
  const needle = quote?.trim() ?? "";
  const start = needle ? turn.text.indexOf(needle) : -1;
  if (start < 0) return <>{turn.text}</>;
  return <>{turn.text.slice(0, start)}<mark>{needle}</mark>{turn.text.slice(start + needle.length)}</>;
}

function SessionDetail({ session, domains, onUpdate }: {
  session: SessionView; domains: DomainSpec[]; onUpdate: (session: SessionView) => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const turnsRef = useRef(new Map<number, HTMLLIElement>());
  const selectedFact = selectedIndex === null ? null : session.facts[selectedIndex] ?? null;
  const evidenceTurn = selectedFact?.evidence_turn ?? null;
  useEffect(() => {
    if (evidenceTurn !== null) turnsRef.current.get(evidenceTurn)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [evidenceTurn, selectedIndex]);

  useEffect(() => {
    if (session.extraction !== "pending") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await getSession({ sessionId: session.id, signal: controller.signal });
        if (controller.signal.aborted) return;
        setPollError(null);
        onUpdate(next);
        if (next.extraction !== "pending") return;
      } catch (error) {
        if (controller.signal.aborted) return;
        setPollError(apiErrorMessage(error));
      }
      timer = setTimeout(() => void poll(), 2000);
    }
    timer = setTimeout(() => void poll(), 2000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [session.id, session.extraction, onUpdate]);

  return <div className="session-workspace">
    <div className="session-detail">
      <section aria-label="선택한 안부">
        <h2>선택한 안부</h2><p>{formatStartTime(session.started_at)}</p>
        <span className={`badge state-${session.state}`}>{stateLabels[session.state]}</span>
        <p role="status" className="extraction-status">{extractionMessage(session)}</p>
        {pollError && <p role="alert">{pollError}</p>}
      </section>
      <section aria-label="알림">
        <h2>알림 {session.alerts.length}건</h2>
        {session.alerts.length === 0 ? <p>이 안부의 알림이 없어요.</p> : session.alerts.map((alert) => <AlertCard key={alert.id} alert={alert} />)}
      </section>
      <section aria-label="영역별 사실">
        <h2>영역별 사실</h2>
        <p className="helper">근거가 있는 사실을 누르면 해당 대화를 보여 드려요.</p>
        {session.facts.length === 0 && <p>아직 정리된 사실이 없어요.</p>}
        {domains.map((domain) => {
          const facts = session.facts.map((fact, index) => ({ fact, index })).filter(({ fact }) => fact.domain === domain.id);
          if (facts.length === 0) return null;
          return <div className="fact-group" key={domain.id}>
            <h3>{domain.label}</h3>
            {facts.map(({ fact, index }) => {
              const item = domain.items.find((item) => item.key === fact.item);
              const contents = <>
                <strong>{item?.label ?? fact.item}</strong>
                <span className="fact-value">{item ? formatFactValue(item, fact.value) : fact.value === null ? "묻지 못함" : String(fact.value)}</span>
                <span className="fact-meta"><span className={`badge certainty-${fact.certainty}`}>{certaintyLabels[fact.certainty]}</span><span>{periodLabels[fact.period]}</span>{fact.evidence_turn !== null && <span>근거 대화 {fact.evidence_turn}번</span>}</span>
              </>;
              return fact.evidence_turn === null
                ? <div className="fact-row" key={index}>{contents}</div>
                : <button className="fact-row" key={index} aria-pressed={selectedIndex === index} onClick={() => setSelectedIndex(selectedIndex === index ? null : index)}>{contents}</button>;
            })}
          </div>;
        })}
      </section>
    </div>
    <section className="staff-transcript" aria-label="전체 대화">
      <h2>대화 기록</h2>
      {session.turns.length === 0 ? <p>아직 대화가 없어요.</p> : <ol>
        {session.turns.map((turn) => <li key={turn.index} ref={(element) => { if (element) turnsRef.current.set(turn.index, element); else turnsRef.current.delete(turn.index); }} className={evidenceTurn === turn.index ? "selected-turn" : ""}>
          <div className="turn-heading"><span>{turn.index}번</span><strong>{turn.speaker === "ai" ? "AI" : "어르신"}</strong></div>
          <p><TurnText turn={turn} quote={evidenceTurn === turn.index ? selectedFact?.evidence_quote ?? null : null} /></p>
        </li>)}
      </ol>}
    </section>
  </div>;
}
