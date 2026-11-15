import { useEffect, useRef, useState } from "react";
import { apiErrorMessage, createSession, getClients, replyToSession, reportNoResponse } from "./api";
import type { SessionState, SessionView, SupportPlan } from "./api";
import { staffLink } from "./route";

type Clients =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; plans: SupportPlan[] };
type Conversation =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "session"; session: SessionView; request: "idle" | "pending" };
const outcomes: Record<SessionState, string> = {
  scheduled: "안부가 예정되어 있어요.", in_progress: "안부를 나누고 있어요.",
  completed: "안부를 마쳤어요.", escalated: "응급 안내로 마쳤어요.", no_answer: "대답이 없어 마쳤어요.",
};

export default function CheckinPage() {
  const [clients, setClients] = useState<Clients>({ kind: "loading" });
  const [clientId, setClientId] = useState("");
  const [conversation, setConversation] = useState<Conversation>({ kind: "idle" });
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const operationRef = useRef<AbortController | null>(null);
  const newestRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setClients({ kind: "loading" });
    void getClients(controller.signal).then((plans) => {
      if (controller.signal.aborted) return;
      setClients({ kind: "ready", plans });
      setClientId(plans[0]?.client.id ?? "");
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setClients({ kind: "error", message: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => () => operationRef.current?.abort(), []);

  const session = conversation.kind === "session" ? conversation.session : null;
  const busy = conversation.kind === "starting" || (conversation.kind === "session" && conversation.request === "pending");
  const canReply = session?.awaiting_reply === true && !busy;
  useEffect(() => {
    newestRef.current?.scrollIntoView({ block: "nearest" });
  }, [session?.id, session?.turns.length]);
  useEffect(() => {
    if (canReply) inputRef.current?.focus({ preventScroll: true });
  }, [canReply]);

  async function act(kind: "start" | "reply" | "no-response") {
    if (operationRef.current || busy) return;
    if (kind === "start" ? !clientId : !canReply || !session) return;
    if (kind === "reply" && (!text.trim() || Array.from(text).length > 500)) {
      setError("한 글자 이상, 500자 이하로 적어 주세요.");
      return;
    }
    const controller = new AbortController();
    operationRef.current = controller;
    setError(null);
    if (kind === "start") setConversation({ kind: "starting" });
    else if (session) setConversation({ kind: "session", session, request: "pending" });
    try {
      let next: SessionView;
      if (kind === "start") next = await createSession({ clientId, signal: controller.signal });
      else if (session && kind === "reply") next = await replyToSession({ sessionId: session.id, text, signal: controller.signal });
      else if (session) next = await reportNoResponse({ sessionId: session.id, signal: controller.signal });
      else return;
      if (controller.signal.aborted) return;
      setConversation({ kind: "session", session: next, request: "idle" });
      if (kind === "reply") setText("");
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(apiErrorMessage(error));
      setConversation(session ? { kind: "session", session, request: "idle" } : { kind: "idle" });
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
    }
  }

  return <main className="checkin-page">
    <header><p className="eyebrow">어르신 안부</p><h1>오늘은 어떠셨어요?</h1><p>천천히, 편하게 적어 주세요.</p></header>
    {clients.kind === "loading" && <p role="status">대상자를 불러오고 있어요…</p>}
    {clients.kind === "error" && <section><p role="alert">{clients.message}</p><button className="secondary" onClick={() => setRetry((v) => v + 1)}>다시 불러오기</button></section>}
    {clients.kind === "ready" && <>
      <section aria-label="안부 대상자">
        <label htmlFor="checkin-client">안부를 나눌 분</label>
        <select id="checkin-client" value={clientId} disabled={conversation.kind !== "idle"} onChange={(event) => setClientId(event.target.value)}>
          {clients.plans.map((plan) => <option key={plan.client.id} value={plan.client.id}>{plan.client.alias}</option>)}
        </select>
        {clients.plans.length === 0 ? <p>등록된 대상자가 없어요.</p> : conversation.kind === "idle" || conversation.kind === "starting"
          ? <button disabled={!clientId || busy} onClick={() => void act("start")}>{busy ? "안부를 준비하고 있어요…" : "안부 시작"}</button> : null}
      </section>
      {session && <section aria-label="안부 대화">
        <h2>나누는 이야기</h2>
        <div className="checkin-messages" role="log" aria-label="안부 대화 기록" aria-live="polite">
          {session.turns.map((turn) => <div key={turn.index} className={`bubble ${turn.speaker}`}><span className="speaker">{turn.speaker === "ai" ? "AI" : "어르신"}</span><p>{turn.text}</p></div>)}
          <div ref={newestRef} />
        </div>
        {session.awaiting_reply ? <>
          <form onSubmit={(event) => { event.preventDefault(); void act("reply"); }}>
            <label htmlFor="reply">답변을 적어 주세요</label>
            <input id="reply" ref={inputRef} value={text} disabled={!canReply} autoComplete="off" onChange={(event) => setText(event.target.value)} />
            <button type="submit" disabled={!canReply || !text.trim()}>{busy ? "잠시만 기다려 주세요…" : "보내기"}</button>
          </form>
          <button className="secondary demo-button" disabled={!canReply} onClick={() => void act("no-response")}>시연용: 대답 없음</button>
        </> : <div className="checkin-outcome">
          <p role="status">{outcomes[session.state]}</p>
          <a className="button-link" href={staffLink(session.id)}>담당자 화면에서 보기</a>
          <button className="secondary" onClick={() => { setConversation({ kind: "idle" }); setText(""); setError(null); }}>새 안부</button>
        </div>}
      </section>}
    </>}
    {error && <p role="alert">{error}</p>}
  </main>;
}
