import { useEffect, useRef, useState } from "react";
import { AlertCard } from "./AlertInbox";
import FactReviewPanel from "./FactReviewPanel";
import SessionChecklist, { TurnText } from "./SessionChecklist";
import { apiErrorMessage, getSession, retrySessionExtraction } from "./api";
import type { Alert, DomainSpec, Fact, SessionView } from "./api";
import { extractionMessage, formatStartTime, stateLabels } from "./presentation";
import { recordsLink, reportLink } from "./route";
import { InterviewHeading, InterviewFollowup } from "./InterviewReportLayout";
import InterviewReportSources from "./InterviewReportSources";

export default function SessionDetail({ session, alerts, domains, onUpdate, reportAlias, onChecklistReady }: {
  session: SessionView; alerts: Alert[]; domains: DomainSpec[]; onUpdate: (session: SessionView) => void;
  reportAlias?: string;
  onChecklistReady?: (session: SessionView | null) => void;
}) {
  const [contextFact, setContextFact] = useState<Fact | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const retryController = useRef<AbortController | null>(null);
  const transcriptRef = useRef<HTMLDetailsElement>(null);
  const turnsRef = useRef(new Map<number, HTMLLIElement>());
  const selectedFact = contextFact && session.facts.includes(contextFact) ? contextFact : null;
  function showTranscriptTurn(fact: Fact) {
    if (fact.evidence_turn === null || !transcriptRef.current) return;
    setContextFact(fact);
    transcriptRef.current.open = true;
    const target = turnsRef.current.get(fact.evidence_turn);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }
  useEffect(() => () => retryController.current?.abort(), []);

  async function retryExtraction() {
    if (retryController.current) return;
    const controller = new AbortController();
    retryController.current = controller;
    setRetrying(true);
    setRetryError(null);
    try {
      const current = await retrySessionExtraction({ sessionId: session.id, signal: controller.signal });
      if (!controller.signal.aborted) onUpdate(current);
    } catch (reason) {
      if (!controller.signal.aborted) setRetryError(apiErrorMessage(reason));
    } finally {
      if (retryController.current === controller) retryController.current = null;
      if (!controller.signal.aborted) setRetrying(false);
    }
  }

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

  const report = reportAlias !== undefined;
  const hasUrgent = alerts.some((alert) => alert.severity === "urgent");
  const priority = { urgent: 0, warning: 1, watch: 2 };
  const orderedAlerts = report ? [...alerts].sort((a, b) => priority[a.severity] - priority[b.severity]) : alerts;
  const alertSection = alerts.length > 0 && <section className="session-alerts" aria-label="알림">
    <h2>{report ? "면담 중 발생한 알림" : "알림"} {alerts.length}건</h2>
    {report && hasUrgent && <p className="report-urgent-note">실시간 호출 아님 · 응급 상황은 119에 직접 연락해야 해요.</p>}
    {orderedAlerts.map((alert) => <AlertCard key={alert.id} alert={alert} domains={domains} />)}
  </section>;
  return <div className={report ? "session-record interview-sheet" : "session-record"}>
    {report && <InterviewHeading session={session} alias={reportAlias} />}
    <section className={report ? "report-processing" : undefined} aria-label={report ? "내용 정리 상태" : "선택한 안부"}>
      {!report && <div className="session-record-header">
        <h2>선택한 안부</h2>
        <time dateTime={session.started_at ?? undefined}>{formatStartTime(session.started_at)}</time>
        <span className={`badge state-${session.state}`}>{stateLabels[session.state]}</span>
        {alerts.length === 0 && <span className="session-no-alerts">알림 없음</span>}
        <a className="session-report-link" href={recordsLink({ sessionId: session.id, clientId: session.client_id })}>면담 기록 검토</a>
        <a className="session-report-link" href={reportLink(session.id)}>면담 결과지 보기</a>
      </div>}
      {(!report || session.extraction !== "skipped") && (session.extraction !== "done" || session.rejected_facts > 0) &&
        <p role="status" className="extraction-status">{extractionMessage(session)}</p>}
      {(session.extraction === "failed" || (session.extraction === "pending" && session.extraction_note)) && <>
        {session.extraction === "pending" && <p>{session.extraction_note}</p>}
        <button type="button" className="secondary" disabled={retrying} onClick={() => void retryExtraction()}>
          {retrying ? "다시 정리하고 있어요…" : "다시 정리하기"}
        </button>
      </>}
      {retryError && <p role="alert">{retryError}</p>}
      {pollError && <p role="alert">{pollError}</p>}
    </section>
    {(!report || hasUrgent) && alertSection}
    <SessionChecklist session={session} domains={domains} onShowTurn={showTranscriptTurn} onReady={onChecklistReady} />
    {report && !hasUrgent && alertSection}
    {report && <InterviewFollowup session={session} domains={domains} />}
    <FactReviewPanel key={session.id} session={session} domains={domains} onUpdate={onUpdate} readOnly={report} />
    <section className="session-record-transcript" aria-label="전체 대화">
      <h2>대화 기록</h2>
      {session.turns.length === 0 ? <p>아직 대화가 없어요.</p> : <details ref={transcriptRef}>
        <summary>전체 대화 {session.turns.length}개 발화</summary>
        <div className="staff-transcript"><ol>
          {session.turns.map((turn) => <li key={turn.index} tabIndex={-1} ref={(element) => { if (element) turnsRef.current.set(turn.index, element); else turnsRef.current.delete(turn.index); }} className={selectedFact?.evidence_turn === turn.index ? "selected-turn" : ""}>
            <div className="turn-heading"><span>{turn.index}번</span><strong>{turn.speaker === "ai" ? session.interviewer ? "면담자" : "AI" : "어르신"}</strong></div>
            <p><TurnText turn={turn} quote={selectedFact?.evidence_turn === turn.index ? selectedFact.evidence_quote : null} /></p>
          </li>)}
        </ol></div>
      </details>}
    </section>
    {report && <InterviewReportSources />}
  </div>;
}
