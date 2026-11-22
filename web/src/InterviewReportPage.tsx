import { useCallback, useEffect, useState } from "react";
import { apiErrorMessage, apiErrorStatus, getClientPlan, getClients, getDomains, getSession } from "./api";
import type { DomainSpec, SessionView } from "./api";
import { recordsLink, staffLink } from "./route";
import SessionDetail from "./SessionDetail";

type ReportState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; session: SessionView; domains: DomainSpec[]; alias: string };

export default function InterviewReportPage({ sessionId }: { sessionId: string | null }) {
  const [data, setData] = useState<ReportState>({ kind: "loading" });
  const [printableSession, setPrintableSession] = useState<SessionView | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!sessionId) {
      setData({ kind: "error", message: "결과지를 보려면 담당자 화면에서 안부 기록을 선택해 주세요." });
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    setData({ kind: "loading" });
    async function load(id: string) {
      try {
        const [session, domains] = await Promise.all([getSession({ sessionId: id, signal }), getDomains(signal)]);
        if (signal.aborted) return;
        if (session.id !== id) throw new Error("선택한 면담 기록을 확인할 수 없어요.");
        const plan = await getClientPlan(session.client_id, signal).then(result => result.plan).catch(async reason => {
          if (apiErrorStatus(reason) !== 404) throw reason;
          return (await getClients(signal)).find(entry => entry.client.id === session.client_id);
        });
        if (signal.aborted) return;
        if (plan?.client.id !== session.client_id) throw new Error("기록의 대상자를 확인할 수 없어요.");
        setData({ kind: "ready", session, domains, alias: plan.client.alias });
      } catch (reason) {
        if (!signal.aborted) setData({ kind: "error", message: apiErrorMessage(reason) });
      }
    }
    void load(sessionId);
    return () => controller.abort();
  }, [sessionId, retry]);
  useEffect(() => {
    const previous = document.title;
    document.title = "안부 면담 결과지 · 돌봄이음";
    window.scrollTo(0, 0);
    return () => { document.title = previous; };
  }, [sessionId]);
  const updateSession = useCallback((session: SessionView) => {
    setData((current) => current.kind === "ready" && current.session.id === session.id
      && current.session.client_id === session.client_id ? { ...current, session } : current);
  }, []);

  return <main className="staff-page interview-page">
    <nav className="interview-tools" aria-label="면담 결과지 메뉴">
      <a href={data.kind === "ready" ? staffLink(data.session.id) : "#/staff"}>← 담당자 화면</a>
      {data.kind === "ready" && <a href={recordsLink({ sessionId: data.session.id, clientId: data.session.client_id })}>면담 기록 검토</a>}
      {data.kind === "ready" && <button type="button" className="secondary" disabled={printableSession !== data.session}
        onClick={() => window.print()}>인쇄 · PDF 저장</button>}
    </nav>
    {data.kind === "loading" && <p role="status">면담 결과지를 불러오고 있어요…</p>}
    {data.kind === "error" && <section><h1>면담 결과지</h1><p role="alert">{data.message}</p>
      {sessionId && <button type="button" className="secondary" onClick={() => setRetry((value) => value + 1)}>다시 불러오기</button>}
    </section>}
    {data.kind === "ready" && <SessionDetail session={data.session} domains={data.domains}
      alerts={data.session.alerts} reportAlias={data.alias} onUpdate={updateSession} onChecklistReady={setPrintableSession} />}
  </main>;
}
