import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Clock3, PhoneIncoming, Settings2 } from "lucide-react";
import { apiErrorMessage, apiErrorStatus, getClients } from "./api";
import type { SessionView, SupportPlan } from "./api";
import CheckinPage from "./CheckinPage";
import { createWebCall, declineWebCall, endCall, getCall, getClientCalls, markCallMissed, ringWebCall, startCall } from "./phone-api";
import type { CallDetail, CallRecord, CallStatus } from "./phone-api";
import ReceiverHistory from "./ReceiverHistory";
import ReceiverDirectory from "./ReceiverDirectory";
import TodayTip from "./TodayTip";
import { playIncomingRingtone } from "./ringtone";
import { Icon } from "./icons";
import "./webcall.css";
import "./secondary.css";
import "./receiver.css";
import "./care-tools.css";

const labels: Record<CallStatus, string> = {
  queued: "예약 대기", ringing: "수신 중", in_progress: "통화 중", completed: "통화 완료", stopped: "중간 종료",
  no_answer: "응답 없음", escalated: "응급 안내 후 종료", cancelled: "취소·거절",
};
const waiting = (call: CallRecord) => ["queued", "ringing", "in_progress"].includes(call.status);
const webCalls = (calls: CallRecord[]) => calls.filter((call) => call.mode === "web");
type Action = "create" | "ring" | "answer" | "decline" | "missed" | "cancel" | "resume" | "refresh" | "close";
type Creation = { requestId: string; scheduledFor: string; kind: "schedule" | "test" };
const callDate = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
});
function callTime(call: CallRecord): string {
  return callDate.format(new Date(call.scheduled_for ?? call.created_at));
}

function localDateTime(date: Date): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function ringAt(call: CallRecord): number {
  const event = [...call.events].reverse().find((event) => event.type === "ringing");
  return Date.parse(event?.at ?? call.scheduled_for ?? call.created_at);
}

function IncomingCall({ alias, seconds, scheduled, action, error, needsRefresh, onAnswer, onDecline, onRefresh }: {
  alias: string; seconds: number; scheduled: boolean; action: Action | null; error: string | null; needsRefresh: boolean;
  onAnswer: () => void; onDecline: () => void; onRefresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const answerButton = useRef<HTMLButtonElement>(null);
  const busy = action !== null;
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      node.showModal();
      answerButton.current?.focus({ preventScroll: true });
    }
    return () => node?.close();
  }, []);
  const titleId = "webcall-incoming-title";
  const initial = alias.trim().slice(0, 1) || "어";
  return <dialog ref={dialog} className="incoming-card" aria-labelledby={titleId} onCancel={event => event.preventDefault()}>
    <div className="incoming-top"><span><i aria-hidden="true" />{action === "answer" ? "통화 연결 중" : action === "decline" ? "수신 거절 중" : "웹 안부 전화 수신"}</span>
      <b className="ring" role="timer" aria-label={`수신 종료까지 ${seconds}초`}>{seconds}초</b></div>
    <div className="incoming-who"><i aria-hidden="true">{initial}</i>
      <div><h2 id={titleId}>{alias.includes("어르신") ? alias : `${alias} 어르신`}</h2><p>{scheduled ? "예약된 웹 안부 전화" : "수신 미리보기"}</p></div></div>
    {error && <p role="alert">{error}</p>}
    {needsRefresh && <button type="button" className="btn ghost" disabled={busy} onClick={onRefresh}>최신 수신 상태 다시 확인</button>}
    <div className="incoming-actions">
      <button className="btn ghost" type="button" disabled={busy || needsRefresh} onClick={onDecline}>거절</button>
      <button ref={answerButton} className="btn accept" type="button" disabled={busy || needsRefresh} onClick={onAnswer}>받기</button>
    </div>
  </dialog>;
}

export default function WebCallPage({ initialClientId, view }: { initialClientId?: string; view?: "booking" }) {
  const [plans, setPlans] = useState<SupportPlan[]>([]);
  const [clientId, setClientId] = useState("");
  const [loadingClients, setLoadingClients] = useState(true);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [autoListen, setAutoListen] = useState(true);
  const [autoSend, setAutoSend] = useState(view !== "booking");
  const [scheduled, setScheduled] = useState(() => localDateTime(new Date(Date.now() + 60_000)));
  const [activeSession, setActiveSession] = useState<{ callId: string; sessionId: string; autoListen: boolean; autoSend: boolean } | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bookingError, setBookingError] = useState("");
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const [syncNeeded, setSyncNeeded] = useState(false);
  const [creationPending, setCreationPending] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState("");
  const notificationRequest = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const creations = useRef(new Map<string, Creation>());
  const attempts = useRef(new Set<string>());
  const clientRef = useRef(clientId);
  const callsRef = useRef(calls);
  const contextRef = useRef<AudioContext | null>(null);
  const stopRingtone = useRef<(() => void) | null>(null);
  const acceptedCall = useRef<string | null>(null);
  const sessionRead = useRef<AbortController | null>(null);
  const bookingHeading = useRef<HTMLHeadingElement>(null);
  const focusedBooking = useRef(false);
  clientRef.current = clientId;
  callsRef.current = calls;

  useEffect(() => {
    if (view !== "booking") {
      focusedBooking.current = false;
    } else if (clientId && !loadingClients && !activeSession && bookingHeading.current && !focusedBooking.current) {
      focusedBooking.current = true;
      bookingHeading.current.focus({ preventScroll: true });
      bookingHeading.current.scrollIntoView({ block: "start" });
    }
  }, [view, clientId, loadingClients, activeSession]);

  const openCalls = calls.filter(waiting).sort((a, b) => {
    const rank = (call: CallRecord) => call.status === "in_progress" ? 0 : call.status === "ringing" ? 1 : 2;
    return rank(a) - rank(b) || Date.parse(a.scheduled_for ?? a.created_at) - Date.parse(b.scheduled_for ?? b.created_at);
  });
  const pending = openCalls[0] ?? null;
  const quickCallOccupied = pending !== null && (pending.status !== "queued"
    || Date.parse(pending.scheduled_for ?? pending.created_at) <= Date.now() + 5000);
  const bookingUnavailable = !historyReady || busy !== null || creationPending || syncNeeded;
  const incoming = enabled && !activeSession && pending?.status === "ringing" && clock < ringAt(pending) + 30_000 ? pending : null;
  const currentClient = plans.find((plan) => plan.client.id === clientId)?.client;
  const alias = currentClient?.alias ?? "어르신";
  const remaining = incoming ? Math.max(0, Math.ceil((ringAt(incoming) + 30_000 - clock) / 1000)) : 0;

  useEffect(() => {
    const controller = new AbortController();
    setLoadingClients(true); setError(null);
    void getClients(controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      setPlans(list);
      const requested = initialClientId ? list.find((plan) => plan.client.id === initialClientId)?.client.id ?? "" : list[0]?.client.id ?? "";
      setClientId((current) => current && list.some((plan) => plan.client.id === current) ? current : requested);
      if (initialClientId && !requested) setError("선택한 대상자를 찾을 수 없어요. 안부를 나눌 분을 직접 선택해 주세요.");
    }).catch((reason) => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoadingClients(false); });
    return () => controller.abort();
  }, [initialClientId, retry]);

  const apply = useCallback((next: CallDetail) => {
    if (next.call.client_id !== clientRef.current || next.call.mode !== "web") return;
    setCalls((current) => [next.call, ...current.filter((call) => call.id !== next.call.id)]
      .sort((a, b) => b.created_at.localeCompare(a.created_at)));
  }, []);

  useEffect(() => {
    operation.current?.abort(); operation.current = null;
    sessionRead.current?.abort(); sessionRead.current = null;
    setCalls([]); setHistoryReady(false); setBusy(null); setError(null); setBookingError(""); setNotice(""); setSyncNeeded(false);
    setCreationPending(creations.current.has(clientId));
    setEnabled(false); acceptedCall.current = null; setActiveSession(null);
    if (!clientId) return;
    const controller = new AbortController();
    setLoading(true);
    void getClientCalls(clientId, controller.signal).then((history) => {
      if (!controller.signal.aborted) { setCalls(webCalls(history)); setHistoryReady(true); }
    }).catch((reason) => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [clientId]);

  useEffect(() => {
    if (!enabled || !clientId || activeSession) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function poll() {
      try {
        const beforeRead = callsRef.current;
        const history = webCalls(await getClientCalls(clientId, controller.signal));
        if (controller.signal.aborted) return;
        // An in-flight read may predate a booking or cancellation made in this tab.
        setCalls((current) => current === beforeRead && !operation.current ? history : current);
      } catch { /* A failed background read never starts or ends a call. Explicit refresh remains available. */ }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 5000);
    }
    timer = window.setTimeout(() => void poll(), 5000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [enabled, clientId, activeSession]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [enabled]);

  function stopTones() {
    stopRingtone.current?.();
    stopRingtone.current = null;
  }
  function disableWaiting() {
    setEnabled(false); stopTones();
    setNotice("수신 대기를 껐어요. 다시 켜면 저장된 예약을 받을 수 있어요.");
  }
  function enableWaiting() {
    if (!clientId) return;
    // This call occurs only in a user gesture. It never requests microphone access.
    try {
      const context = contextRef.current ?? new AudioContext();
      contextRef.current = context;
      void context.resume().catch(() => setNotice("소리를 재생하지 못했어요. 화면의 수신 알림에서 받아 주세요."));
    } catch { setNotice("이 브라우저에서는 벨소리 대신 화면으로 수신을 알려드려요."); }
    setEnabled(true); setClock(Date.now());
  }
  useEffect(() => {
    if (!incoming || syncNeeded || busy === "answer" || busy === "decline" || busy === "missed") return;
    const context = contextRef.current;
    const deadline = ringAt(incoming) + 30_000;
    function ringWhenAudible() {
      stopTones();
      const seconds = (deadline - Date.now()) / 1000;
      if (context?.state === "running" && seconds > 0) stopRingtone.current = playIncomingRingtone(context, seconds);
    }
    ringWhenAudible();
    context?.addEventListener("statechange", ringWhenAudible);
    let notification: Notification | null = null;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        notification = new Notification("돌봄이음에서 전화가 왔어요", { body: `${alias} · 돌봄이음 화면에서 받아 주세요.`, tag: incoming.id });
        notification.onclick = () => { window.focus(); notification?.close(); };
      } catch { /* In-page ringing continues when OS notifications are unavailable. */ }
    }
    return () => { context?.removeEventListener("statechange", ringWhenAudible); stopTones(); notification?.close(); };
  }, [incoming?.id, alias, syncNeeded, busy === "answer" || busy === "decline" || busy === "missed"]);

  useEffect(() => () => {
    notificationRequest.current += 1;
    operation.current?.abort(); sessionRead.current?.abort(); stopTones();
    void contextRef.current?.close().catch(() => {});
  }, []);
  useEffect(() => {
    if (!enabled && !activeSession) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    const navigate = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
      if (anchor && anchor.hash !== location.hash && !window.confirm("이 화면을 떠나면 웹 통화와 수신 대기가 멈춰요. 저장된 통화는 돌아와서 다시 확인할 수 있어요. 이동할까요?")) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    document.addEventListener("click", navigate, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", navigate, true); };
  }, [enabled, activeSession]);

  async function act(action: Exclude<Action, "create">, call: CallRecord | null = pending,
    voiceSettings = { autoListen, autoSend }) {
    if (operation.current || !clientId || (action !== "refresh" && !call)) return;
    if (action === "answer" || action === "decline" || action === "missed") stopTones();
    const controller = new AbortController(); operation.current = controller;
    setBusy(action); setError(null); setBookingError("");
    try {
      if (action === "refresh") {
        const history = webCalls(await getClientCalls(clientId, controller.signal));
        if (controller.signal.aborted) return;
        setCalls(history); setHistoryReady(true); setSyncNeeded(false);
        attempts.current.clear();
        setNotice("저장된 웹 통화 상태를 다시 확인했어요.");
        return;
      }
      let next: CallDetail;
      if (action === "ring") next = await ringWebCall(call!, controller.signal);
      else if (action === "answer") next = await startCall(call!, controller.signal);
      else if (action === "decline") next = await declineWebCall(call!, controller.signal);
      else if (action === "missed") next = await markCallMissed(call!, controller.signal);
      else if (action === "resume" || action === "close") {
        next = await getCall(call!.id, controller.signal);
        if (action === "close" && waiting(next.call)) next = await endCall(next.call, controller.signal);
      } else next = await endCall(call!, controller.signal);
      if (controller.signal.aborted) return;
      apply(next); setSyncNeeded(false);
      if (action === "answer" || action === "resume") {
        if (next.call.status !== "in_progress" || !next.session?.awaiting_reply) {
          setNotice("이미 마친 안부예요. 최근 웹 통화에서 기록을 확인해 주세요."); return;
        }
        stopTones(); acceptedCall.current = next.call.id;
        setActiveSession({ callId: next.call.id, sessionId: next.session.id, ...voiceSettings });
      } else if (action === "missed") setNotice("30초 동안 받지 않아 응답 없음으로 기록했어요. 마이크는 켜지지 않았어요.");
      else if (action === "decline") setNotice("웹 음성 안부를 거절했어요. 마이크는 켜지지 않았어요.");
      else if (action === "cancel") setNotice("예약을 취소했어요.");
      else if (action === "close") { acceptedCall.current = null; setActiveSession(null); setNotice("웹 음성 안부를 마쳤어요. 최근 통화에서 대화와 근거를 확인할 수 있어요."); }
    } catch (reason) {
      if (controller.signal.aborted) return;
      setSyncNeeded(true);
      setError(apiErrorStatus(reason) === 409 ? "다른 화면에서 통화 상태가 바뀌었어요. 최신 상태를 확인한 뒤 다시 시도해 주세요." : apiErrorMessage(reason));
      if (call) {
        try { const canonical = await getCall(call.id, controller.signal); if (!controller.signal.aborted) apply(canonical); }
        catch { /* Keep the last known call and provide explicit retry. */ }
      }
    } finally { if (operation.current === controller) { operation.current = null; setBusy(null); } }
  }

  useEffect(() => {
    if (!enabled || !pending || busy || activeSession || syncNeeded || operation.current) return;
    const due = Date.parse(pending.scheduled_for ?? pending.created_at);
    const action = pending.status === "queued" && clock >= due ? "ring"
      : pending.status === "ringing" && clock >= ringAt(pending) + 30_000 ? "missed" : null;
    if (!action) return;
    const key = `${pending.id}:${pending.revision}:${action}`;
    if (attempts.current.has(key)) return;
    attempts.current.add(key); void act(action, pending);
  }, [enabled, pending?.id, pending?.revision, pending?.status, clock, busy, activeSession, syncNeeded]);

  async function schedule(kind: Creation["kind"]) {
    if (operation.current || !clientId || !historyReady || syncNeeded) return;
    let creation = creations.current.get(clientId);
    setBookingError(""); setNotice("");
    if (!creation) {
      if (kind === "test" && quickCallOccupied) return;
      const date = kind === "test" ? new Date(Date.now() + 5000) : new Date(scheduled);
      const now = Date.now();
      if (!Number.isFinite(date.getTime()) || (kind === "schedule" && date.getTime() <= now) || date.getTime() > now + 30 * 86400_000) {
        setBookingError("지금부터 30일 이내의 미래 날짜와 시각을 선택해 주세요.");
        return;
      }
      if (openCalls.some((call) => call.scheduled_for && Date.parse(call.scheduled_for) === date.getTime())) {
        setBookingError("같은 시각에 예약된 전화가 있어요. 아래 예약을 확인하거나 다른 시각을 선택해 주세요.");
        return;
      }
      creation = { requestId: crypto.randomUUID(), scheduledFor: date.toISOString(), kind };
      creations.current.set(clientId, creation);
    }
    if (!enabled) enableWaiting();
    const controller = new AbortController(); operation.current = controller;
    setBusy("create"); setError(null); setCreationPending(true);
    try {
      const result = await createWebCall(clientId, creation.requestId, creation.scheduledFor, controller.signal);
      if (controller.signal.aborted) return;
      apply(result); creations.current.delete(clientId); setCreationPending(false); setSyncNeeded(false);
      setNotice(creation.kind === "test" ? "5초 뒤 전화를 예약했어요. 벨이 울리면 ‘받기’를 눌러 주세요."
        : `${alias}의 안부 전화를 ${callTime(result.call)}에 예약했어요.`);
    } catch (reason) {
      if (controller.signal.aborted) return;
      const status = apiErrorStatus(reason);
      if (status !== undefined && [400, 404, 409, 422].includes(status)) {
        creations.current.delete(clientId); setCreationPending(false);
        setBookingError(apiErrorMessage(reason));
      } else {
        setBookingError(`${apiErrorMessage(reason)} ‘같은 예약 요청 다시 확인’을 눌러 저장 여부를 확인해 주세요.`);
      }
    } finally { if (operation.current === controller) { operation.current = null; setBusy(null); } }
  }

  const onSessionUpdate = useCallback((session: SessionView) => {
    const callId = acceptedCall.current;
    if (!callId || session.client_id !== clientRef.current) return;
    sessionRead.current?.abort();
    const controller = new AbortController(); sessionRead.current = controller;
    void getCall(callId, controller.signal).then((detail) => { if (!controller.signal.aborted) apply(detail); })
      .catch(() => { /* Session content is already saved; refresh reconciles its call metadata. */ });
  }, [apply]);
  async function closeConversation() {
    const call = callsRef.current.find((entry) => entry.id === acceptedCall.current);
    if (call) await act("close", call);
  }

  function primaryCallControl() {
    if (!clientId) return <p role="status">안부를 나눌 분을 선택해 주세요.</p>;
    if (loading) return <p role="status">통화 상태를 불러오고 있어요…</p>;
    const working = busy !== null;
    if (!historyReady || syncNeeded) return <button type="button" disabled={working} aria-busy={busy === "refresh"}
      onClick={() => void act("refresh")}>{busy === "refresh" ? "통화 상태를 확인하고 있어요…" : "통화 상태 다시 불러오기"}</button>;

    if (pending?.status === "in_progress") return <>
      <button type="button" disabled={working} aria-busy={busy === "resume"} onClick={() => {
        enableWaiting();
        void act("resume", pending);
      }}><Icon name="phone" size={19}/>{busy === "resume" ? "이전 대화를 열고 있어요…" : "이어서 통화"}</button>
    </>;

    if (pending) {
      if (enabled) {
        const seconds = Math.max(0, Math.ceil((Date.parse(pending.scheduled_for ?? pending.created_at) - clock) / 1000));
        return <p role="status">{pending.status !== "queued" ? "수신 상태를 확인하고 있어요…"
          : seconds > 60 ? `다음 전화는 ${callTime(pending)}에 울려요.` : `벨이 울리기까지 ${seconds}초 · 수신 화면에서 ‘받기’를 눌러 주세요.`}</p>;
      }
      return <>
        <button type="button" disabled={working} onClick={() => {
          enableWaiting();
        }}><Icon name="phone-in" size={19}/>{pending.status === "ringing" ? "수신 화면 열기" : "예약 전화 기다리기"}</button>
      </>;
    }
    if (creationPending && busy !== "create") return <button type="button" disabled={working}
      onClick={() => void schedule(creations.current.get(clientId)?.kind ?? "test")}>같은 통화 요청 다시 확인</button>;
    return <>
      <button type="button" disabled={working} aria-busy={busy === "create"} onClick={() => void schedule("test")}>
        <Icon name="phone" size={19}/>{busy === "create" ? "시험 전화 준비 중…" : "시험 전화 걸기"}
      </button>
    </>;
  }
  async function requestNotifications() {
    if (typeof Notification === "undefined" || notificationBusy) return;
    const requestId = ++notificationRequest.current;
    let timer: number | undefined;
    setNotificationBusy(true);
    setNotificationMessage("주소창 옆의 알림 권한 창에서 허용 여부를 골라 주세요. 알림 없이도 통화할 수 있어요.");
    try {
      const permission = await Promise.race([
        Notification.requestPermission(),
        new Promise<NotificationPermission>((resolve) => { timer = window.setTimeout(() => resolve("default"), 8000); }),
      ]);
      if (notificationRequest.current !== requestId) return;
      setNotificationPermission(permission);
      setNotificationMessage(permission === "granted" ? "브라우저 알림을 허용했어요. 이제 통화를 시작할 수 있어요."
        : permission === "denied" ? "브라우저 알림 없이 화면의 벨소리와 수신 창으로 통화해요."
        : "알림 권한 선택을 아직 확인하지 못했어요. 주소창 옆 권한 창을 확인하거나, 알림 없이 통화를 시작해 주세요.");
    } catch {
      if (notificationRequest.current === requestId) setNotificationMessage("브라우저 알림을 사용할 수 없어요. 알림 없이 화면의 벨소리와 수신 창으로 통화할 수 있어요.");
    } finally {
      window.clearTimeout(timer);
      if (notificationRequest.current === requestId) setNotificationBusy(false);
    }
  }

  if (activeSession) return <div className="webcall-conversation">
    {error && <div className="webcall-call-error"><p role="alert">{error}</p><button type="button" className="secondary" disabled={busy !== null}
      onClick={() => void closeConversation()}>통화 상태 확인하고 돌아가기</button></div>}
    <CheckinPage key={activeSession.sessionId} initialClientId={clientId} initialSessionId={activeSession.sessionId} callMode
      callAutoListen={activeSession.autoListen} callAutoSend={activeSession.autoSend} onSessionUpdate={onSessionUpdate}
      onCallClose={() => void closeConversation()} />
  </div>;

  const receiverHref = clientId ? "#/call?" + new URLSearchParams({ client: clientId }) : "#/call";
  const bookingParams = new URLSearchParams({ view: "booking" });
  if (clientId) bookingParams.set("client", clientId);
  const incomingDialog = incoming && <IncomingCall alias={alias} seconds={remaining} scheduled={Boolean(incoming.scheduled_for)}
    action={busy} error={error} needsRefresh={syncNeeded}
    onAnswer={() => void act("answer", incoming)} onDecline={() => void act("decline", incoming)} onRefresh={() => void act("refresh")} />;
  if (view === "booking") {
    const datePart = scheduled.slice(0, 10);
    const timePart = scheduled.slice(11, 16) || "10:00";
    const upcoming = openCalls;
    return <main className="md-secondary md-sec-schedule schedule-page">
      <header className="md-sc-pagehead"><div><p className="md-sc-dateline">{new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(new Date())}</p><h1 ref={bookingHeading} tabIndex={-1}>안부 전화 예약</h1></div>
        <a className="btn ghost" href={receiverHref}><Icon name="phone-in" size={16} />전화 받기</a>
      </header>
      <div className="md-sc-layout">
        <section className="md-sc-paper md-sc-book">
          <header className="md-sc-section-head"><div><span className="md-sc-section-icon"><Icon name="calendar" size={19} /></span><h2>새 예약</h2></div></header>
          <form className="md-sc-form" onSubmit={event => { event.preventDefault(); void schedule("schedule"); }} onChange={() => setBookingError("")}>
            <label htmlFor="webcall-client">대상자</label>
            <select id="webcall-client" value={clientId} disabled={loadingClients || busy !== null || (enabled && pending !== null)} required
              onChange={event => { setHistoryReady(false); setLoading(true); setCalls([]); setEnabled(false); setClientId(event.target.value); }}>
              {!plans.length && <option value="">등록된 대상자가 없습니다</option>}
              {plans.map(plan => <option key={plan.client.id} value={plan.client.id}>{plan.client.alias.includes("어르신") ? plan.client.alias : `${plan.client.alias} 어르신`}</option>)}
            </select>
            <div className="md-sc-dates">
              <div><label htmlFor="webcall-date">예약 날짜</label>
                <input type="date" id="webcall-date" min={localDateTime(new Date()).slice(0, 10)} value={datePart} required
                  onChange={event => setScheduled(`${event.target.value}T${timePart}`)} /></div>
              <div><label htmlFor="webcall-clock">시각</label>
                <input type="time" step={60} id="webcall-clock" value={timePart} required
                  onChange={event => setScheduled(`${datePart}T${event.target.value}`)} /></div>
            </div>
            <p className="md-sc-form-hint"><Icon name="clock" size={14} />현재 기기 시간 기준 · 30일 이내에 예약할 수 있어요.</p>
            <div className="md-sc-form-foot">
              <button type="submit" className="md-sc-action" disabled={!clientId || bookingUnavailable}>
                <Icon name="check" size={16} />{busy === "create" ? "예약 중…" : "전화 예약하기"}
              </button>
            </div>
          </form>
          {bookingError && <p className="md-sc-notice is-error" role="alert">{bookingError}</p>}
          {notice && <p className="md-sc-notice" role="status">{notice}</p>}
          {error && <div className="md-sc-notice is-error"><p role="alert">{error}</p>{!plans.length && <button type="button" className="md-sc-link" onClick={() => setRetry(value => value + 1)}>대상자 다시 불러오기</button>}</div>}
          <div className="md-sc-form-hint">
            {enabled ? <button type="button" className="md-sc-link" disabled={busy !== null} onClick={disableWaiting}>수신 대기 끄기</button>
              : <button type="button" className="md-sc-link" disabled={!clientId || busy !== null} onClick={enableWaiting}>예약 시각 알림 켜기</button>}
            {(!historyReady || syncNeeded) && !loading && clientId && <button type="button" className="md-sc-link" disabled={busy !== null} onClick={() => void act("refresh")}>예약 상태 다시 확인</button>}
            {creationPending && busy !== "create" && <button type="button" className="md-sc-link" disabled={busy !== null || syncNeeded} onClick={() => void schedule(creations.current.get(clientId)?.kind ?? "schedule")}>같은 예약 요청 다시 확인</button>}
          </div>
          <details className="webcall-advanced"><summary>음성·알림 설정</summary>
            <fieldset className="webcall-options" disabled={busy !== null}><legend>받은 뒤 음성 설정</legend>
              <label><input type="checkbox" checked={autoListen} onChange={event => setAutoListen(event.target.checked)} />받은 뒤 자동으로 듣기</label>
              <label><input type="checkbox" checked={autoSend} onChange={event => setAutoSend(event.target.checked)} />음성으로 인식한 답변 바로 보내기</label>
            </fieldset>
            {notificationPermission === "default" && <button type="button" className="md-sc-link" disabled={notificationBusy} onClick={() => void requestNotifications()}>{notificationBusy ? "알림 권한을 기다리고 있어요" : "브라우저 수신 알림 허용하기"}</button>}
            {notificationMessage && <p role="status">{notificationMessage}</p>}
          </details>
        </section>
        <section className="md-sc-paper md-sc-agenda">
          <header className="md-sc-section-head"><div><span className="md-sc-section-icon"><Icon name="clock" size={19} /></span><h2>예약 일정</h2></div><small>{upcoming.length}건</small></header>
          {upcoming.length > 0 && <p className="helper">{enabled ? "전화를 받을 때까지 이 화면을 열어 두세요." : "이 기기에서 벨을 받으려면 예약 시각 알림을 켜 주세요."}</p>}
          {loading && <p role="status">예약을 불러오고 있어요.</p>}
          {!loading && upcoming.length > 0 && <ol className="md-sc-timeline">{upcoming.map(call => <li key={call.id}>
            <time dateTime={call.scheduled_for ?? call.created_at}>{callTime(call)}</time>
            <div className="md-sc-booking"><strong>{alias.includes("어르신") ? alias : `${alias} 어르신`}</strong>
              {call.status !== "in_progress" && <button className="md-sc-cancel" type="button" onClick={() => setCancelling(call.id)} aria-label={alias + " 예약 취소"}>취소</button>}
            </div>
            <p className="helper">{labels[call.status]}</p>
            {call.status === "in_progress" && <div className="md-sc-confirm"><button type="button" disabled={busy !== null || syncNeeded} onClick={() => { enableWaiting(); void act("resume", call); }}>이어서 통화</button>
              <button type="button" disabled={busy !== null || syncNeeded} onClick={() => void act("close", call)}>통화 종료</button></div>}
            {cancelling === call.id && <div className="md-sc-confirm"><p>이 예약을 취소할까요?</p><div>
              <button type="button" onClick={() => setCancelling(null)}>유지</button>
              <button type="button" disabled={busy !== null || syncNeeded} onClick={() => { setCancelling(null); void act("cancel", call); }}>예약 취소</button>
            </div></div>}
          </li>)}</ol>}
          {!loading && upcoming.length === 0 && <div className="md-sc-agenda-empty"><Icon name="calendar" size={24} /><strong>예정된 전화가 없습니다</strong></div>}
        </section>
      </div>
      {incomingDialog}
    </main>;
  }

  const stateKnown = historyReady && !syncNeeded && !loading;
  const isResuming = pending?.status === "in_progress";
  const callState = !stateKnown ? "상태 확인 중" : isResuming ? "이어서 통화 가능"
    : pending?.status === "ringing" ? "전화 수신 중" : pending ? "수신 예정" : "예정된 통화 없음";
  const activeTime = stateKnown && pending ? (isResuming ? pending.started_at : pending.scheduled_for) : null;
  const help = !stateKnown ? "" : isResuming ? "지난 대화를 멈춘 곳에서 이어갑니다."
    : pending ? (enabled ? "" : "수신 대기를 켜 두면 이 화면에서 전화를 받을 수 있어요.")
    : "시험 전화를 걸면 5초 뒤 이 화면에 전화가 옵니다.";
  function chooseClient(id: string) {
    if (id === clientId || busy || (enabled && pending)) return;
    setHistoryReady(false); setLoading(true); setCalls([]); setEnabled(false); setClientId(id);
  }

  return <main className="receiver-page">
    <div className="rv-inner">
    <header className="rv-header">
      <h1>전화 받기</h1>
      <div className="rv-toolbar">
        <button className="rv-availability" type="button" role="switch" aria-label="수신 대기" aria-checked={enabled}
          disabled={!clientId || loadingClients || busy !== null} onClick={enabled ? disableWaiting : enableWaiting}>
          <span className="rv-switch" aria-hidden="true"/>{enabled ? "수신 대기 중" : "수신 대기 꺼짐"}
        </button>
        <a className="rv-schedule" href={"#/call?" + bookingParams}><Icon name="calendar" size={16}/>예약 일정</a>
      </div>
    </header>
    {notice && <p className="rv-notice" role="status">{notice}</p>}
    <div className="rv-workspace">
      <ReceiverDirectory plans={plans} selectedId={clientId} loading={loadingClients}
        locked={busy !== null || (enabled && pending !== null)} onSelect={chooseClient}/>
      <div className="rv-detail">
        <section className="rv-current" aria-labelledby="rv-current-title">
          <h2 className="rv-section-title" id="rv-current-title"><PhoneIncoming size={18} aria-hidden="true"/>현재 통화</h2>
          {currentClient ? <div className="rv-session">
            <div className="rv-contact">
              <div className="rv-identity"><h3>{alias}</h3>
                <span className="rv-state" data-active={Boolean(stateKnown && pending)} role="status"><i aria-hidden="true"/>{callState}</span>
              </div>
              {activeTime && <p className="rv-time"><Clock3 size={14} aria-hidden="true"/>{isResuming ? "시작" : "예약"}<time dateTime={activeTime}>{callDate.format(new Date(activeTime))}</time></p>}
              {help && <p className="rv-instruction">{help}</p>}
            </div>
            <div className="rv-primary">{primaryCallControl()}</div>
          </div> : <p className="rv-placeholder" role="status">{loadingClients ? "대상자를 불러오고 있어요…" : plans.length ? "안부를 나눌 분을 선택해 주세요." : "통화할 대상자가 없습니다."}</p>}
          {pending && enabled && <p className="rv-lock-hint">다른 대상자를 선택하려면 상단의 수신 대기를 꺼 주세요.</p>}
          {bookingError && <p role="alert">{bookingError}</p>}
          {error && <div className="rv-error"><p role="alert">{error}</p>
            {!plans.length && <button type="button" onClick={() => setRetry(value => value + 1)}>대상자 다시 불러오기</button>}</div>}
        </section>
      {clientId && <TodayTip clientId={clientId}/>}
      {!loadingClients && plans.length > 0 && (
        <details className="rv-settings"><summary><Settings2 aria-hidden="true" size={18} /><strong>음성·수신 설정</strong>
          <span>자동 듣기 {autoListen ? "켬" : "끔"} · 자동 전송 {autoSend ? "켬" : "끔"}</span>
          <ChevronDown className="rv-chevron" aria-hidden="true" size={18} /></summary>
        <div className="rv-settings-body"><fieldset disabled={busy !== null}><legend>받은 뒤 음성 설정</legend>
          <label><input type="checkbox" checked={autoListen} onChange={(event) => setAutoListen(event.target.checked)} />받은 뒤 자동으로 듣기</label>
          <label><input type="checkbox" checked={autoSend} onChange={(event) => setAutoSend(event.target.checked)} />음성으로 인식한 답변 바로 보내기</label>
          <p className="helper">전화처럼 이어서 대화하려면 두 항목을 선택하세요. ‘받기’나 ‘이어서 통화’를 누른 뒤에만 선택한 설정으로 마이크를 사용해요.</p>
          {pending && !quickCallOccupied && <button type="button" className="secondary" disabled={bookingUnavailable} onClick={() => void schedule("test")}>5초 뒤 시험 전화 걸기</button>}
        </fieldset>
        <div className="rv-reception"><h3>수신 알림</h3>
        <p>상단에서 수신 대기를 켜고 이 화면을 열어 두세요. 브라우저를 닫거나 화면을 잠그면 벨이 울리지 않을 수 있어요.</p>
        <div className="rv-notifications">
          {notificationPermission === "default" && <p>다른 화면을 보고 있을 때도 수신 안내를 받으려면 알림을 허용해 주세요.</p>}
          {notificationPermission === "default" && <button type="button" className="secondary" aria-busy={notificationBusy} disabled={notificationBusy} onClick={() => void requestNotifications()}>{notificationBusy ? "알림 권한 선택을 기다리고 있어요…" : "브라우저 수신 알림 허용하기"}</button>}
          {notificationMessage && <p role="status">{notificationMessage}</p>}
          {notificationPermission === "granted" && <p className="helper">브라우저 알림 허용됨 · 대기를 켰을 때만 안내해요.</p>}
          {notificationPermission === "denied" && <p className="helper">브라우저 알림이 차단되어 있어요. 이 화면의 벨소리와 수신 창으로 알려드려요.</p>}
          {notificationPermission === "unsupported" && <p className="helper">이 브라우저에서는 화면의 벨소리와 수신 창을 이용해 주세요.</p>}
        </div></div></div>
        </details>
      )}
    {clientId && <ReceiverHistory calls={calls} clientId={clientId} loading={loading}
      ready={historyReady && !syncNeeded} busy={busy !== null} onRefresh={() => void act("refresh")}/>}
      </div>
    </div>
    </div>
    {incomingDialog}
  </main>;
}
