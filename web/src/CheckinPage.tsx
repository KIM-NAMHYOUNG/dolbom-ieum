import { useEffect, useRef, useState } from "react";
import { apiErrorMessage, apiErrorStatus, cancelPreparedReply, createSession, endSession, getClients, getSession, prepareReply, replyToSession, reportNoResponse } from "./api";
import type { SessionState, SessionView, SupportPlan, Turn } from "./api";
import { formatStartTime } from "./presentation";
import { reportLink } from "./route";
import { useCheckinVoice } from "./useCheckinVoice";
import { clearCheckinRecovery as clearBrowserCheckinRecovery, readCheckinRecovery, saveCheckinRecovery as saveBrowserCheckinRecovery } from "./sessionRecovery";
import type { CheckinRecovery } from "./sessionRecovery";
import "./checkin-chat.css";

type Clients =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; plans: SupportPlan[] };
type Conversation =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "restoring" }
  | { kind: "restore-error"; message: string }
  | { kind: "session"; session: SessionView; request: "idle" | "pending" };
const outcomes: Record<SessionState, string> = {
  scheduled: "안부가 예정되어 있어요.", in_progress: "안부를 나누고 있어요.",
  completed: "안부를 마쳤어요.", stopped: "안부를 여기서 마쳤어요.", escalated: "응급 안내로 마쳤어요.", no_answer: "대답이 없어 마쳤어요.",
};

type Mode = "text" | "voice";

interface CheckinProps {
  initialClientId?: string;
  initialSessionId?: string;
  callMode?: boolean;
  callAutoListen?: boolean;
  callAutoSend?: boolean;
  onSessionUpdate?: (session: SessionView) => void;
  onCallClose?: () => void;
}

export default function CheckinPage({ initialClientId, initialSessionId, callMode = false,
  callAutoListen = false, callAutoSend = false, onSessionUpdate, onCallClose }: CheckinProps) {
  const [clients, setClients] = useState<Clients>({ kind: "loading" });
  const [clientId, setClientId] = useState("");
  const [conversation, setConversation] = useState<Conversation>({ kind: "idle" });
  const [mode, setMode] = useState<Mode>("text");
  const [autoSend, setAutoSend] = useState(callMode && callAutoSend);
  const [continuous, setContinuous] = useState(callMode && callAutoListen);
  const [paused, setPaused] = useState(false);
  const [ending, setEnding] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [savedCheckin, setSavedCheckin] = useState<CheckinRecovery | null>(null);
  const [resumeRequired, setResumeRequired] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const operationRef = useRef<AbortController | null>(null);
  const pausedRef = useRef(false);
  const endingRef = useRef(false);
  const pauseRef = useRef<() => void>(() => {});
  const logRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const followMessages = useRef(true);
  const displayedSession = useRef<string | null>(null);
  const [newMessages, setNewMessages] = useState(false);
  const [pendingText, setPendingText] = useState("");
  const [callNow, setCallNow] = useState(Date.now);
  const updateCallback = useRef(onSessionUpdate);
  updateCallback.current = onSessionUpdate;
  const preparedRef = useRef<{ id: string; sessionId: string; promptKey: string; text: string;
    audioKey: string; controller: AbortController } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setClients({ kind: "loading" });
    void getClients(controller.signal).then(async (plans) => {
      if (controller.signal.aborted) return;
      setClients({ kind: "ready", plans });
      const saved = initialSessionId
        ? { clientId: initialClientId ?? "", sessionId: initialSessionId, savedAt: Date.now() }
        : callMode ? null : readCheckinRecovery();
      const target = initialClientId
        ? plans.find((plan) => plan.client.id === initialClientId)?.client.id ?? ""
        : plans.find((plan) => plan.client.id === saved?.clientId)?.client.id ?? plans[0]?.client.id ?? "";
      setClientId(target);
      if (initialSessionId && (!initialClientId || target !== initialClientId)) {
        setConversation({ kind: "restore-error", message: "통화 대상자를 확인할 수 없어요. 통화 목록에서 다시 열어 주세요." });
        return;
      }
      if (saved?.clientId === target) {
        setSavedCheckin(saved);
        await restoreSession(saved, controller, callMode ? "voice" : undefined);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setClients({ kind: "error", message: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [retry, initialClientId, initialSessionId, callMode]);
  useEffect(() => () => operationRef.current?.abort(), []);
  useEffect(() => () => invalidatePrepared(), []);

  const session = conversation.kind === "session" ? conversation.session : null;
  useEffect(() => { if (session) updateCallback.current?.(session); }, [session]);
  useEffect(() => {
    if (!callMode || !session?.awaiting_reply) return;
    setCallNow(Date.now());
    const interval = window.setInterval(() => setCallNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [callMode, session?.id, session?.awaiting_reply]);
  const busy = conversation.kind === "starting" || conversation.kind === "restoring"
    || (conversation.kind === "session" && conversation.request === "pending");
  const canReply = session?.awaiting_reply === true && !busy && !resumeRequired && !paused;
  const turn = session?.turns.at(-1);
  const prompt = mode === "voice" && !resumeRequired && session && turn?.speaker === "ai"
    ? { key: `${session.id}:${turn.index}`, text: turn.text, preparedId: session.speech_token }
    : null;
  const voice = useCheckinVoice(prompt, ({ text, autoSendAllowed, audioKey }) => {
    setText(text);
    if (autoSend && autoSendAllowed && !pausedRef.current && Array.from(text).length <= 500) {
      void act("reply", text, audioKey);
    }
  }, {
    enabled: mode === "voice" && !paused && !resumeRequired,
    continuous, canReply,
    onNoResponse: () => act("no-response"),
    speculative: autoSend && continuous,
    onCandidateTranscript: prepareCandidate,
    onCandidateInvalidated: invalidatePrepared,
  });
  const canSubmit = canReply && (mode === "text" || voice.idle);
  const recognized = mode === "voice" && voice.phase.kind === "recognized";
  const sendLabel = voice.phase.kind === "recognized" && voice.phase.needsReview ? "확인하고 보내기" : "보내기";
  const preview = mode === "voice" && (voice.phase.kind === "listening" || voice.phase.kind === "transcribing") ? voice.previewText : "";
  const visibleText = busy && pendingText ? "" : preview || text;

  // Web calls are restored from their server call ID. They must not replace a
  // separately open text check-in's tab-scoped recovery pointer.
  function saveCheckinRecovery(id: string, sessionId: string) {
    return callMode || saveBrowserCheckinRecovery(id, sessionId);
  }
  function clearCheckinRecovery(sessionId?: string) {
    return callMode || clearBrowserCheckinRecovery(sessionId);
  }
  useEffect(() => {
    const log = logRef.current;
    if (!log || !session) return;
    if (displayedSession.current !== session.id) {
      displayedSession.current = session.id; followMessages.current = true;
      window.scrollTo({ top: 0 });
    }
    if (followMessages.current) { log.scrollTop = log.scrollHeight; setNewMessages(false); }
    else setNewMessages(true);
  }, [session?.id, session?.turns.length, pendingText, busy]);
  useEffect(() => {
    if (!session) return;
    function resize() {
      mainRef.current?.style.setProperty("--chat-viewport-height", `${window.visualViewport?.height ?? window.innerHeight}px`);
      const log = logRef.current;
      if (log && followMessages.current) log.scrollTop = log.scrollHeight;
    }
    resize();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    if (logRef.current) observer?.observe(logRef.current);
    window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    return () => { observer?.disconnect(); window.visualViewport?.removeEventListener("resize", resize); window.removeEventListener("resize", resize); };
  }, [session?.id]);
  useEffect(() => {
    const input = inputRef.current;
    if (input) { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 144)}px`; }
  }, [visibleText]);
  useEffect(() => {
    if (canSubmit && (mode === "text" || recognized)) inputRef.current?.focus({ preventScroll: true });
  }, [canSubmit, mode, recognized]);

  pauseRef.current = pauseConversation;
  useEffect(() => {
    function hidden() { if (document.hidden) pauseRef.current(); }
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);

  function invalidatePrepared() {
    const previous = preparedRef.current;
    preparedRef.current = null;
    if (!previous) return;
    previous.controller.abort();
    void cancelPreparedReply({ sessionId: previous.sessionId, preparedId: previous.id }).catch(() => {});
  }

  function prepareCandidate(candidate: { text: string; audioKey: string }) {
    if (!session || !prompt || !canReply || !autoSend || !continuous || pausedRef.current
      || !crypto.randomUUID || document.hidden) return;
    const current = preparedRef.current;
    if (current?.audioKey === candidate.audioKey && current.text === candidate.text) return;
    invalidatePrepared();
    const controller = new AbortController();
    const job = { id: crypto.randomUUID(), sessionId: session.id, promptKey: prompt.key,
      text: candidate.text, audioKey: candidate.audioKey, controller };
    preparedRef.current = job;
    void prepareReply({ sessionId: session.id, text: job.text, preparedId: job.id,
      expectedTurn: turn!.index, signal: controller.signal }).catch(() => {
        if (preparedRef.current === job) preparedRef.current = null;
      });
  }

  function pauseConversation() {
    pausedRef.current = true;
    voice.release();
    setPaused(true);
    setPendingText("");
    if (!session) return;
    operationRef.current?.abort();
    operationRef.current = null;
    setConversation((current) => current.kind === "session" ? { ...current, request: "idle" } : current);
  }

  async function resumeCurrent(nextMode: Mode) {
    if (!session || operationRef.current) return;
    const controller = new AbortController();
    operationRef.current = controller;
    try { await restoreSession({ clientId: session.client_id, sessionId: session.id, savedAt: Date.now() }, controller, nextMode); }
    finally { if (operationRef.current === controller) operationRef.current = null; }
  }

  function useText() {
    voice.release();
    setContinuous(false);
    setAutoSend(false);
    if (paused || operationRef.current) {
      pauseConversation();
      void resumeCurrent("text");
    } else setMode("text");
  }

  async function restoreSession(saved: CheckinRecovery, controller: AbortController, continueAs?: Mode) {
    setConversation({ kind: "restoring" });
    setError(null);
    setMode("text");
    if (!continueAs) { setAutoSend(false); setContinuous(false); }
    try {
      const current = await getSession({ sessionId: saved.sessionId, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (current.client_id !== saved.clientId) {
        setConversation({ kind: "restore-error", message: "이전 안부의 대상자가 일치하지 않아요. 이전 안부를 닫고 다시 시작해 주세요." });
        return;
      }
      setConversation({ kind: "session", session: current, request: "idle" });
      const preparingAnswer = current.awaiting_reply && current.turns.at(-1)?.speaker === "elder";
      const interrupted = preparingAnswer || document.hidden;
      setResumeRequired(current.awaiting_reply && (!continueAs || interrupted));
      pausedRef.current = interrupted;
      setPaused(interrupted);
      if (preparingAnswer) setError("서버에서 다음 질문을 준비하고 있어요. 잠시 후 다시 이어가 주세요.");
      else if (continueAs && !interrupted) setMode(continueAs);
      setStorageUnavailable(current.awaiting_reply
        ? !saveCheckinRecovery(current.client_id, current.id)
        : !clearCheckinRecovery(current.id));
      if (!current.awaiting_reply) setSavedCheckin(null);
    } catch (reason) {
      if (!controller.signal.aborted) setConversation({
        kind: "restore-error",
        message: apiErrorStatus(reason) === 404
          ? "서버에서 이전 안부를 찾지 못했어요. 다시 확인하거나 새 안부를 시작해 주세요."
          : apiErrorMessage(reason),
      });
    }
  }

  async function retryRestore() {
    if (!savedCheckin || operationRef.current) return;
    const controller = new AbortController();
    operationRef.current = controller;
    try { await restoreSession(savedCheckin, controller); }
    finally { if (operationRef.current === controller) operationRef.current = null; }
  }

  async function act(kind: "start" | "reply" | "no-response", answer = text, audioKey?: string): Promise<boolean> {
    if (operationRef.current || busy || (kind !== "start" && pausedRef.current)) return false;
    if (kind === "start" ? !clientId : !canReply || !session) return false;
    if (kind === "reply" && (!answer.trim() || Array.from(answer).length > 500)) {
      setError("한 글자 이상, 500자 이하로 적어 주세요.");
      return false;
    }
    const controller = new AbortController();
    const candidate = preparedRef.current;
    const preparedId = kind === "reply" && audioKey && candidate?.audioKey === audioKey
      && candidate.text === answer.trim() && candidate.sessionId === session?.id && candidate.promptKey === prompt?.key
      ? candidate.id : undefined;
    if (preparedId) preparedRef.current = null; // Handed to the final request; a prompt change must not cancel its audio.
    else invalidatePrepared();
    operationRef.current = controller;
    setPendingText(kind === "reply" ? answer.trim() : "");
    setError(null);
    if (kind === "start") setConversation({ kind: "starting" });
    else if (session) setConversation({ kind: "session", session, request: "pending" });
    try {
      let next: SessionView;
      if (kind === "start") next = await createSession({ clientId, signal: controller.signal });
      else if (session && kind === "reply") next = await replyToSession({ sessionId: session.id, text: answer, preparedId, signal: controller.signal });
      else if (session) next = await reportNoResponse({ sessionId: session.id, signal: controller.signal });
      else return false;
      if (controller.signal.aborted) return false;
      setConversation({ kind: "session", session: next, request: "idle" });
      const hidden = document.hidden;
      pausedRef.current = hidden;
      setPaused(hidden);
      setResumeRequired(hidden && next.awaiting_reply);
      setSavedCheckin(next.awaiting_reply ? { clientId: next.client_id, sessionId: next.id, savedAt: Date.now() } : null);
      setStorageUnavailable(next.awaiting_reply
        ? !saveCheckinRecovery(next.client_id, next.id)
        : !clearCheckinRecovery(next.id));
      if (kind === "reply") setText("");
      setPendingText("");
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      setError(apiErrorMessage(error));
      setPendingText("");
      setConversation(session ? { kind: "session", session, request: "idle" } : { kind: "idle" });
      return false;
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
    }
  }

  async function stopSession() {
    if (!session || endingRef.current) return;
    endingRef.current = true;
    setEnding(true);
    pauseConversation();
    setContinuous(false);
    setAutoSend(false);
    const controller = new AbortController();
    operationRef.current = controller;
    setConversation({ kind: "session", session, request: "pending" });
    setError(null);
    try {
      const ended = await endSession({ sessionId: session.id, signal: controller.signal });
      if (controller.signal.aborted) return;
      setConversation({ kind: "session", session: ended, request: "idle" });
      setResumeRequired(false);
      setSavedCheckin(null);
      clearCheckinRecovery(ended.id);
      if (ended.state === "escalated" && mode === "voice" && !document.hidden) {
        pausedRef.current = false; setPaused(false);
      } else setMode("text");
    } catch (reason) {
      if (!controller.signal.aborted) {
        setConversation({ kind: "session", session, request: "idle" });
        setError(apiErrorMessage(reason));
      }
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
      endingRef.current = false;
      setEnding(false);
    }
  }

  const alias = clients.kind === "ready" ? clients.plans.find((plan) => plan.client.id === clientId)?.client.alias ?? "어르신" : "어르신";
  const resultTime = session?.ended_at ?? session?.started_at;
  const micStatus = {
    preparing: "질문 음성을 준비하고 있어요", speaking: "돌봄이음이 말하고 있어요", permission: "마이크를 여는 중이에요",
    ready: "마이크가 꺼져 있어요", listening: "마이크 켜짐 · 말씀을 듣고 있어요", recognized: "인식된 답변을 확인해 주세요",
    transcribing: "말씀을 글로 옮기고 있어요", "reporting-silence": "다음 안내를 준비하고 있어요",
    blocked: "질문을 재생해 주세요", "playback-error": "질문 재생이 멈췄어요", "capture-error": "음성 입력을 확인해 주세요", paused: "일시정지",
  };
  const chatStatus = session && !session.awaiting_reply ? outcomes[session.state] : paused || resumeRequired ? "일시정지" : busy ? "답변 준비 중"
    : mode === "voice" ? micStatus[voice.phase.kind] : "글로 답해 주세요";
  const callStatus = session && !session.awaiting_reply ? chatStatus : paused || resumeRequired ? "통화를 잠시 멈췄어요" : busy ? "답변을 준비하고 있어요"
    : mode === "voice" && voice.phase.kind === "speaking" ? "돌봄이음이 말하고 있어요"
    : mode === "voice" && voice.phase.kind === "transcribing" ? "말씀을 확인하고 있어요" : chatStatus;
  const duration = session?.started_at ? Math.max(0, Math.floor(((session.ended_at ? Date.parse(session.ended_at) : callNow)
    - Date.parse(session.started_at)) / 1000)) : 0;
  const elapsed = `${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}`;
  function latest() {
    followMessages.current = true; setNewMessages(false);
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }

  return <main ref={mainRef} className={`checkin-page ${session ? "has-session" : ""} ${callMode ? "is-web-call" : ""}`}>
    {!session && <header className="checkin-intro"><ChatAvatar /><div><h1>{callMode ? "통화를 연결하고 있어요" : "안부 대화"}</h1><p>{callMode ? "이전 대화를 불러오면 통화를 이어갈 수 있어요." : "말로 이야기할까요, 글로 이야기할까요? 편한 방법을 골라 주세요."}</p></div></header>}
    {clients.kind === "loading" && <p role="status">대상자를 불러오고 있어요…</p>}
    {clients.kind === "error" && <section><p role="alert">{clients.message}</p><button className="secondary" onClick={() => setRetry((v) => v + 1)}>다시 불러오기</button></section>}
    {conversation.kind === "restoring" && <p role="status">이전 안부의 현재 상태를 불러오고 있어요…</p>}
    {conversation.kind === "restore-error" && <section aria-label="이전 안부 복구">
      <p role="alert">{conversation.message}</p>
      <div className="checkin-voice-actions">
        <button type="button" className="secondary" onClick={() => void retryRestore()}>이전 안부 다시 확인</button>
        {callMode ? <button type="button" className="secondary" onClick={onCallClose}>통화 목록으로 돌아가기</button> : <button type="button" className="secondary" onClick={() => {
          if (!clearCheckinRecovery(savedCheckin?.sessionId)) { setStorageUnavailable(true); return; }
          setSavedCheckin(null); setConversation({ kind: "idle" }); setResumeRequired(false); setText("");
          pausedRef.current = false; setPaused(false);
        }}>이전 안부 닫고 새로 시작하기</button>}
      </div>
    </section>}
    {storageUnavailable && <p role="alert">브라우저에 이어하기 정보를 보관할 수 없어요. 현재 화면에서 안부를 마쳐 주세요.</p>}
    {clients.kind === "ready" && <>
      {!session && !callMode && <section className="checkin-setup" aria-label="안부 대상자">
        <label htmlFor="checkin-client">안부를 나눌 분</label>
        <select id="checkin-client" value={clientId} disabled={conversation.kind !== "idle"} onChange={(event) => setClientId(event.target.value)}>
          {!clientId && <option value="">대상자를 선택해 주세요</option>}
          {clients.plans.map((plan) => <option key={plan.client.id} value={plan.client.id}>{plan.client.alias}</option>)}
        </select>
        {conversation.kind !== "session" && clients.plans.length > 0 && <fieldset className="checkin-mode-options" disabled={busy}>
          <legend>어떻게 안부를 나눌까요?</legend>
          <div className="checkin-methods">
            <label><input type="radio" name="checkin-mode" checked={mode === "text"} onChange={() => setMode("text")} /><KeyboardIcon />글로 안부 나누기</label>
            <label><input type="radio" name="checkin-mode" checked={mode === "voice"} onChange={() => setMode("voice")} /><MicIcon />음성으로 안부 나누기</label>
          </div>
          {mode === "voice" && <>
            <label className="checkin-auto-send">
              <input type="checkbox" checked={continuous} onChange={(event) => setContinuous(event.target.checked)} /> 질문 뒤에 자동으로 듣기
            </label>
            <label>
              <input type="checkbox" checked={autoSend} onChange={(event) => setAutoSend(event.target.checked)} /> 말을 마치면 인식 결과를 바로 보내기
            </label>
          </>}
        </fieldset>}
        {clients.plans.length === 0 ? <p>등록된 대상자가 없어요.</p> : conversation.kind === "idle" || conversation.kind === "starting"
          ? <button disabled={!clientId || busy} onClick={() => void act("start")}>{busy ? "안부를 준비하고 있어요…" : "안부 시작"}</button> : null}
      </section>}
      {session && <section className="chat-shell" aria-label={callMode ? "웹 안부 통화" : "안부 대화"}>
        <header className={`chat-topbar ${callMode ? "web-call-topbar" : ""}`}>
          <div className="web-call-identity"><ChatAvatar />
            <div className="chat-title">
              <span className="web-call-eyebrow">{callMode ? "웹 음성 안부" : "안부 대화"} · {alias}</span>
              <h1>돌봄이음</h1>
              <p role="status">{callMode ? callStatus : chatStatus}</p>
            </div>
            {callMode && <time className="web-call-timer" aria-label={`통화 경과 ${Math.floor(duration / 60)}분 ${duration % 60}초`}><PhoneIcon />{elapsed}</time>}
          </div>
          <div className="chat-session-tools">
            {!paused && !resumeRequired && (session.awaiting_reply || (mode === "voice" && !voice.idle)) && <button type="button" className="secondary" onClick={pauseConversation}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 4v12m6-12v12" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" /></svg>일시정지</button>}
            {session.awaiting_reply && <button type="button" className={`secondary ${callMode ? "web-call-hangup" : ""}`} disabled={ending} onClick={() => void stopSession()}>{callMode && <PhoneIcon />}{ending ? "마치는 중…" : callMode ? "통화 종료" : "그만하기"}</button>}
          </div>
        </header>
        <div className="chat-log-wrap">
          <div ref={logRef} className="checkin-messages" role="log" aria-label="안부 대화 기록" aria-live="polite" aria-relevant="additions text"
            tabIndex={0} onScroll={() => {
              const log = logRef.current;
              if (!log) return;
              followMessages.current = log.scrollHeight - log.scrollTop - log.clientHeight < 72;
              if (followMessages.current) setNewMessages(false);
            }}>
            <div className="chat-date">{session.started_at ? new Date(session.started_at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" }) : "오늘"}의 안부</div>
            {session.turns.map((message) => <ChatMessage key={message.index} message={message} />)}
            {pendingText && <ChatMessage message={{ speaker: "elder", text: pendingText, at: null }} pending />}
            {busy && !ending && <div className="chat-message-row ai chat-thinking" role="status"><ChatAvatar /><div><span className="speaker">돌봄이음</span><div className="bubble"><span className="chat-dots" aria-hidden="true"><i /><i /><i /></span><span className="chat-sr-only">답변을 준비하고 있어요.</span></div></div></div>}
          </div>
          {newMessages && <button type="button" className="chat-new-messages" onClick={latest}>새 메시지 ↓</button>}
        </div>
        <div className="chat-footer">
          {(resumeRequired || paused) && session.awaiting_reply && <div className="checkin-resume" role="group" aria-label="안부 이어하기">
            <p>{paused ? "일시정지했어요. 편할 때 이어가 주세요." : "이전 대화를 불러왔어요. 이어갈 방법을 골라 주세요."}</p>
            <div className="checkin-voice-actions"><button type="button" className="secondary" disabled={busy} onClick={() => {
              setContinuous(false); setAutoSend(false); void resumeCurrent("text");
            }}>글로 이어가기</button><button type="button" className="secondary" disabled={busy} onClick={() => void resumeCurrent("voice")}>음성으로 다시 듣고 이어가기</button></div>
          </div>}
          {error && <p role="alert" className="chat-error">{error}</p>}
          {mode === "voice" && <VoiceControls voice={voice} canReply={canReply}
            continuous={continuous} onContinuous={setContinuous} autoSend={autoSend} onAutoSend={setAutoSend}
            onText={session.awaiting_reply && !paused && !resumeRequired ? useText : undefined} />}
          {session.awaiting_reply ? callMode && (paused || resumeRequired) ? null : <>
            <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); if (canSubmit) void act("reply"); }}>
              {mode === "text" && <button type="button" className="chat-mic-button secondary" aria-label="음성으로 이어가기" title="음성으로 이어가기" disabled={!canSubmit} onClick={() => {
                if (turn?.speaker === "ai") voice.requestMic(`${session.id}:${turn.index}`);
                setMode("voice");
              }}><MicIcon /><span>음성</span></button>}
              <div className="chat-input-wrap"><label className="chat-sr-only" htmlFor="reply">{recognized ? "답변을 확인해 주세요" : "답변을 적어 주세요"}</label>
                <textarea id="reply" ref={inputRef} rows={1} value={visibleText} disabled={!canSubmit} autoComplete="off"
                  placeholder={recognized ? "말씀하신 내용을 확인해 주세요" : busy ? "답변을 기다리고 있어요…"
                    : mode === "voice" && voice.phase.kind === "listening" ? "말씀을 마치면 여기에 적혀요"
                    : mode === "voice" && voice.phase.kind === "transcribing" ? "말씀을 받아쓰고 있어요…" : "메시지를 입력하세요"}
                  onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      event.preventDefault(); if (canSubmit && text.trim()) void act("reply");
                    }
                  }} />
              </div>
              <button className="chat-send" type="submit" aria-label={sendLabel} disabled={!canSubmit || !text.trim()}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m4.5 10 15-6L15 20l-4-6.5-6.5-3.5ZM11 13.5 19.5 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg><span className="chat-send-label">{sendLabel}</span></button>
            </form>
            <div className="chat-composer-meta">{mode === "text" ? <span>Enter로 보내기 · Shift+Enter로 줄바꿈</span> : recognized && <span>인식한 내용은 고쳐서 보낼 수 있어요</span>}{Array.from(text).length > 400 && <span>{Array.from(text).length}/500</span>}
              <details className="chat-demo-tools"><summary>시연 메뉴</summary><button type="button" className="secondary" disabled={!canSubmit} onClick={() => void act("no-response")}>시연용: 대답 없음</button></details>
            </div>
          </> : <section className={`checkin-outcome outcome-${session.state}`} aria-label="면담 결과">
            <h2>{outcomes[session.state]}</h2>
            <dl className="checkin-result-fields">
              <div><dt>참여자</dt><dd>{alias}</dd></div>
              {resultTime && Number.isFinite(Date.parse(resultTime)) && <div>
                <dt>{session.ended_at ? "마친 시각" : "시작 시각"}</dt>
                <dd><time dateTime={resultTime}>{formatStartTime(resultTime)}</time></dd>
              </div>}
              <div><dt>남긴 답변</dt><dd>{session.turns.filter((message) => message.speaker === "elder").length}회</dd></div>
            </dl>
            <div className="checkin-result-actions">
              <a className="button-link" href={reportLink(session.id)}>면담 결과지 보기</a>
              {callMode ? <button type="button" className="secondary" disabled={mode === "voice" && !voice.idle} onClick={() => { voice.release(); onCallClose?.(); }}>통화 목록으로 돌아가기</button> : <button className="secondary" disabled={mode === "voice" && !voice.idle} onClick={() => {
                clearCheckinRecovery(session.id); setSavedCheckin(null); setResumeRequired(false);
                voice.release(); pausedRef.current = false; setPaused(false); setContinuous(false);
                setConversation({ kind: "idle" }); setText(""); setError(null); setAutoSend(false); setPendingText("");
              }}>새 안부</button>}
              {paused && mode === "voice" && <button type="button" className="secondary" onClick={() => void resumeCurrent("voice")}>마지막 안내 듣기</button>}
            </div>
          </section>}
        </div>
      </section>}
    </>}
    {error && !session && <p role="alert">{error}</p>}
  </main>;
}

export function ChatAvatar() {
  return <span className="chat-avatar" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><path d="M8 13v6m8-14v22m8-17v12" stroke="currentColor" strokeWidth="4" strokeLinecap="round" /></svg></span>;
}
function MicIcon() {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="8" y="2" width="8" height="13" rx="4" stroke="currentColor" strokeWidth="1.8" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}
function KeyboardIcon() {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="3" stroke="currentColor" strokeWidth="1.7" /><path d="M6 10h.3m3.5 0h.3m3.5 0h.3m3.5 0h.3M7 14h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>;
}
export function PhoneIcon() {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m7 3 3 5-2 2c1 3 3 5 6 6l2-2 5 3c-1 4-4 5-7 3C8 17 4 13 3 7c0-2 1-4 4-4Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
function ChatMessage({ message, pending = false }: { message: Pick<Turn, "speaker" | "text" | "at">; pending?: boolean }) {
  return <article className={`chat-message-row ${message.speaker}`}>
    {message.speaker === "ai" && <ChatAvatar />}
    <div className="chat-message-content"><div className="chat-message-meta"><span className="speaker">{message.speaker === "ai" ? "돌봄이음" : "나"}</span>
      {pending ? <span className="chat-message-time">보내는 중</span> : message.at && <time className="chat-message-time" dateTime={message.at}>{new Date(message.at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}</time>}
      </div><div className={`bubble ${message.speaker} ${pending ? "pending" : ""}`}><p>{message.text}</p></div>
    </div>
  </article>;
}

const voiceMessages = {
  preparing: "질문을 소리로 준비하고 있어요.",
  speaking: "질문을 다 읽으면 말씀해 주세요.",
  blocked: "소리 재생 버튼을 눌러 들어 주세요.",
  permission: "마이크를 연결하고 있어요. 권한 안내가 뜨면 허용해 주세요.",
  listening: "말씀해 주세요. 말씀이 끝나면 자동으로 받아 적어요.",
  transcribing: "말씀을 글로 옮기고 있어요.",
  paused: "일시정지했어요.",
  "reporting-silence": "대답이 없어 한 번 더 여쭤볼게요.",
} as const;

function VoiceControls({ voice, canReply, continuous, onContinuous, autoSend, onAutoSend, onText }: {
  voice: ReturnType<typeof useCheckinVoice>;
  canReply: boolean;
  continuous: boolean;
  onContinuous: (value: boolean) => void;
  autoSend: boolean;
  onAutoSend: (value: boolean) => void;
  onText?: () => void;
}) {
  const phase = voice.phase;
  const failure = phase.kind === "playback-error" || phase.kind === "capture-error";
  let status = "";
  if (phase.kind === "ready") status = canReply ? "버튼을 누르고 편하게 말씀해 주세요." : "";
  else if (phase.kind === "recognized" && phase.needsReview) status = "정확히 들었는지 확인해 주세요. 아래 답변이 맞으면 보내고, 다르면 고쳐서 보내 주세요.";
  else if (phase.kind === "recognized") status = phase.limited
      ? "한 번에 30초까지 들을 수 있어요. 인식한 답변을 확인하고 보내 주세요."
      : "글로 옮긴 답변을 확인해 주세요. 고쳐 쓸 수 있어요.";
  else if ("message" in phase) status = phase.message;
  else status = voiceMessages[phase.kind];

  return <div className="checkin-voice" role="group" aria-label="음성 안부" data-review={phase.kind === "recognized" && phase.needsReview || undefined}>
    <div className="chat-voice-main">{status && <p role={failure ? "alert" : "status"}><span className={`chat-voice-indicator ${phase.kind === "listening" ? "listening" : ""}`} aria-hidden="true" />{status}</p>}
      {canReply && (phase.kind === "speaking" || phase.kind === "preparing") && <button type="button" className="secondary" onClick={voice.interruptAndListen}><MicIcon />바로 대답하기</button>}
      {canReply && phase.kind === "listening" && <button type="button" className="recording" onClick={voice.stop}>지금 받아쓰기</button>}
      {canReply && voice.idle && <button type="button" className="chat-record-button" onClick={() => void voice.listen()}><MicIcon />
        {phase.kind === "recognized" || phase.kind === "capture-error" ? "다시 말씀하기" : "눌러서 말씀하기"}
      </button>}
      {onText && <button type="button" className="secondary" onClick={onText}><KeyboardIcon />글로 입력</button>}
    </div>
    <audio ref={voice.audioRef} controls hidden={phase.kind !== "blocked" && (phase.kind !== "speaking" || !voice.audioRef.current?.getAttribute("src"))} aria-label="안부 질문 재생" />
    {canReply && voice.canRetryTranscription && <button type="button" className="secondary"
      onClick={() => void voice.retryTranscription()}>같은 녹음으로 다시 인식</button>}
    <details className="chat-voice-settings"><summary>음성 설정 · 다시 듣기</summary>
      {canReply && <div className="checkin-live-options">
        <label><input type="checkbox" checked={continuous} onChange={(event) => onContinuous(event.target.checked)} /> 질문 뒤에 자동으로 듣기</label>
        <label><input type="checkbox" checked={autoSend} onChange={(event) => onAutoSend(event.target.checked)} /> 말을 마치면 인식 결과를 바로 보내기</label>
      </div>}
      {voice.idle && phase.kind !== "recognized" && <button type="button" className="secondary" onClick={voice.replay}>
        {onText ? "질문 다시 듣기" : "안내 다시 듣기"}
      </button>}
    </details>
  </div>;
}
