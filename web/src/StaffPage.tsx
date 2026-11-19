import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, ClipboardList, LayoutGrid, MessageSquare, Users } from "lucide-react";
import AlertInbox from "./AlertInbox";
import UpcomingCheckins from "./UpcomingCheckins";
import QuestionBankPanel from "./QuestionBankPanel";
import RecordDraftPanel from "./RecordDraftPanel";
import SessionDetail from "./SessionDetail";
import ClientPlanPanel from "./ClientPlanPanel";
import CallHistoryPanel from "./CallHistoryPanel";
import DemoPanel from "./DemoPanel";
import { apiErrorMessage, getClientSessions, getClients, getDomains, getSession } from "./api";
import type { Alert, DomainSpec, SessionView, SupportPlan } from "./api";
import { formatStartTime, stateLabels } from "./presentation";
import { staffLink } from "./route";
import "./staff-workspace.css";

type StaffData =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "empty" }
  | { kind: "ready"; plans: SupportPlan[]; plan: SupportPlan; domains: DomainSpec[]; sessions: SessionView[]; selected: SessionView | null };

const workspaceLinks = [
  { id: "staff-overview", label: "알림·일정", Icon: LayoutGrid },
  { id: "staff-client-group", label: "대상자 관리", Icon: Users },
  { id: "staff-record-group", label: "모니터링 기록", Icon: ClipboardList },
  { id: "staff-session-group", label: "안부 기록", Icon: MessageSquare },
  { id: "staff-reference-group", label: "질문·시연 관리", Icon: BookOpen },
] as const;

type StaffArea = typeof workspaceLinks[number]["id"];
const deskDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "full", timeZone: "Asia/Seoul" });

function StaffShortcuts({ ready, current, goTo }: { ready: boolean; current: StaffArea; goTo: (id: StaffArea) => void }) {
  const links = workspaceLinks.filter(({ id }) => ready || id === current || id === "staff-overview" || id === "staff-reference-group");
  return <nav className="staff-shortcuts" aria-label="업무 바로가기">
    <label htmlFor="staff-area">업무 선택</label>
    <select id="staff-area" aria-label="이동할 업무" value={current} onChange={(event) => goTo(event.target.value as StaffArea)}>
      {links.map((link) => <option key={link.id} value={link.id}>{link.label}</option>)}
    </select>
    {links.map((link) => <button type="button" key={link.id} aria-controls={link.id} aria-current={current === link.id ? "page" : undefined} onClick={() => goTo(link.id)}>
      <link.Icon size={20} strokeWidth={1.65} aria-hidden="true" />
      {link.label}
    </button>)}
  </nav>;
}

export default function StaffPage({ sessionId, view }: { sessionId: string | null; view?: "clients" }) {
  const [clientId, setClientId] = useState<string | null>(null);
  const [data, setData] = useState<StaffData>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const [inboxAlerts, setInboxAlerts] = useState<Alert[] | null>(null);
  const [inboxRevision, setInboxRevision] = useState(0);
  const clientsView = view === "clients";
  const initialArea = sessionId ? "staff-session-group" : clientsView ? "staff-client-group" : "staff-overview";
  const [area, setArea] = useState<StaffArea>(initialArea);
  useEffect(() => { setArea(initialArea); }, [initialArea]);
  const detailRef = useRef<HTMLDivElement>(null);
  const safetyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const banner = safetyRef.current;
    if (!banner) return;
    const syncHeight = () => document.body.style.setProperty("--safety-height", `${Math.ceil(banner.getBoundingClientRect().height)}px`);
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(banner);
    return () => { observer.disconnect(); document.body.style.removeProperty("--safety-height"); };
  }, []);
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
    if (session.extraction !== "pending") setInboxRevision((value) => value + 1);
  }, []);

  const updateCallSession = useCallback((session: SessionView) => {
    setData((current) => {
      if (current.kind !== "ready" || current.plan.client.id !== session.client_id) return current;
      const present = current.sessions.some((entry) => entry.id === session.id);
      return { ...current, sessions: present ? current.sessions.map((entry) => entry.id === session.id ? session : entry)
        : [session, ...current.sessions], selected: current.selected?.id === session.id ? session : current.selected };
    });
    if (session.extraction !== "pending") setInboxRevision((value) => value + 1);
  }, []);

  const selectedId = data.kind === "ready" ? data.selected?.id : null;
  const scrollToSession = useCallback(() => {
    detailRef.current?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(() => {
    if (area === "staff-session-group" && sessionId && sessionId === selectedId) scrollToSession();
  }, [area, sessionId, selectedId, scrollToSession]);

  function openSession(id: string) {
    if (id === sessionId && area === "staff-session-group") scrollToSession();
    setArea("staff-session-group");
  }

  function selectClient(id: string) {
    setClientId(id);
    if (sessionId) window.location.hash = "/staff";
  }

  const alertsBySession = new Map<string, Alert[]>();
  for (const alert of inboxAlerts ?? []) {
    const group = alertsBySession.get(alert.session_id);
    if (group) group.push(alert);
    else alertsBySession.set(alert.session_id, [alert]);
  }
  function sessionAlerts(session: SessionView): Alert[] {
    const alerts = alertsBySession.get(session.id) ?? [];
    const ids = new Set(alerts.map(({ id }) => id));
    return [...alerts, ...session.alerts.filter(({ id }) => !ids.has(id))];
  }

  return <>
    <div ref={safetyRef} className="safety-banner staff-safety"><div className="staff-safety-inner"><span aria-hidden="true">!</span>실시간 호출 아님 · 응급 상황은 119에 직접 연락해야 해요.</div></div>
    <main className="staff-page staff-workspace">
      <header className="staff-hero">
        <div><h1>{clientsView ? "대상자" : "담당자 업무"}</h1>{!clientsView && <p>{deskDate.format(new Date())}</p>}</div>
        <dl className="staff-overview-counts">
          <div><dt>등록 대상자</dt><dd>{data.kind === "ready" || data.kind === "empty" ? <>{data.kind === "ready" ? data.plans.length : 0}<small>명</small></> : "—"}</dd></div>
          {!clientsView && <div><dt>새 알림</dt><dd>{inboxAlerts ? <>{inboxAlerts.filter((alert) => alert.status === "new").length}<small>건</small></> : "—"}</dd></div>}
        </dl>
      </header>
      <div className="staff-layout">
        {!clientsView && <StaffShortcuts ready={data.kind === "ready"} current={area} goTo={setArea} />}
        <div className="staff-content">
          <div className="staff-overview-grid staff-group" id="staff-overview" hidden={area !== "staff-overview"} aria-label="알림과 예정된 안부" role="group">
            <AlertInbox
              plans={data.kind === "ready" ? data.plans : []}
              domains={data.kind === "ready" ? data.domains : []}
              alerts={inboxAlerts}
              setAlerts={setInboxAlerts}
              revision={inboxRevision}
              onOpenSession={openSession}
            />
            <UpcomingCheckins />
          </div>
          {data.kind === "loading" && <p role="status">안부 기록을 불러오고 있어요…</p>}
          {data.kind === "error" && <section><p role="alert">{data.message}</p><button className="secondary" onClick={() => setRetry((v) => v + 1)}>다시 불러오기</button></section>}
          {data.kind === "empty" && <p>등록된 대상자가 없어요.</p>}
          {data.kind === "ready" && <>
            {area !== "staff-overview" && area !== "staff-reference-group" && <div className="staff-client-picker">
              <label htmlFor="staff-client">대상자</label>
              <select id="staff-client" value={data.plan.client.id} onChange={(event) => selectClient(event.target.value)}>
                {data.plans.map((plan) => <option key={plan.client.id} value={plan.client.id}>{plan.client.alias}</option>)}
              </select>
            </div>}
            <div className="staff-group" id="staff-client-group" hidden={area !== "staff-client-group"} role="group" aria-label="대상자 관리">
              <section className="client-panel" aria-label="대상자 지원 계획">
                <div className="staff-client-heading">
                  <div><h2>{data.plan.client.alias}</h2><p>{data.plan.client.age_band} · {data.plan.client.living}</p></div>
                </div>
                <div className="plan-grid">
                  <div><h3>돌봄 목표</h3><ul>{data.plan.goals.map((goal) => <li key={goal}>{goal}</li>)}</ul></div>
                  <div><h3>연계 서비스</h3><ul>{data.plan.services.map((service, index) => <li key={index}>{service.kind} 주 {service.per_week}회</li>)}</ul></div>
                </div>
                <h3>중점 영역</h3>
                <div className="badge-list">{data.plan.focus_domains.map((id) => <span className="badge" key={id}>{data.domains.find((domain) => domain.id === id)?.label ?? id}</span>)}</div>
              </section>
              <ClientPlanPanel clientId={data.plan.client.id} domains={data.domains} onSaved={(plan) => {
                selectClient(plan.client.id); setRetry((value) => value + 1);
              }} />
              <CallHistoryPanel clientId={data.plan.client.id} alias={data.plan.client.alias} domains={data.domains} sessions={data.sessions}
                onSessionUpdate={updateCallSession} onOpenSession={openSession} />
            </div>
            <div className="staff-group" id="staff-record-group" hidden={area !== "staff-record-group"} role="group" aria-label="모니터링 기록 관리">
              <RecordDraftPanel key={data.plan.client.id} clientId={data.plan.client.id} sessions={data.sessions} domains={data.domains} />
            </div>
            <div className="staff-group" id="staff-session-group" hidden={area !== "staff-session-group"} role="group" aria-label="안부 기록 검토">
              <section aria-label="안부 목록">
                <h2>안부 기록</h2>
                {data.sessions.length === 0 ? <p>아직 안부 기록이 없어요.</p> : <ul className="session-list">
                  {data.sessions.map((session) => <li key={session.id}>
                    <a href={staffLink(session.id)} aria-current={data.selected?.id === session.id ? "true" : undefined}>
                      <span>{formatStartTime(session.started_at)}</span><span className={`badge state-${session.state}`}>{stateLabels[session.state]}</span><span>알림 {sessionAlerts(session).length}건</span>
                    </a>
                  </li>)}
                </ul>}
              </section>
              {data.selected && <div className="selected-session" ref={detailRef}>
                <SessionDetail key={data.selected.id} session={data.selected} alerts={sessionAlerts(data.selected)} domains={data.domains} onUpdate={updateSession} />
              </div>}
            </div>
          </>}
          <div className="staff-group" id="staff-reference-group" hidden={area !== "staff-reference-group"} role="group" aria-label="질문과 시연 관리">
            <QuestionBankPanel askedQuestions={data.kind === 'ready' ? data.selected?.asked_questions : undefined} />
            <DemoPanel />
          </div>
        </div>
      </div>
    </main>
  </>;
}
