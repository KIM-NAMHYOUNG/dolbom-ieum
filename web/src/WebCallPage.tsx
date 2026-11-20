import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellOff, CalendarClock, ChevronDown, History, RefreshCw, Settings2 } from "lucide-react";
import { apiErrorMessage, apiErrorStatus, getClients } from "./api";
import type { SessionView, SupportPlan } from "./api";
import CheckinPage from "./CheckinPage";
import { createWebCall, declineWebCall, endCall, getCall, getClientCalls, markCallMissed, ringWebCall, startCall } from "./phone-api";
import type { CallDetail, CallRecord, CallStatus } from "./phone-api";
import { reportLink } from "./route";
import { playIncomingRingtone } from "./ringtone";
import { Icon } from "./icons";
import "./webcall.css";
import "./secondary.css";

const labels: Record<CallStatus, string> = {
  queued: "예약 대기", ringing: "수신 중", in_progress: "통화 중", completed: "통화 완료",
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
      <b className="ring" aria-hidden="true">{seconds}</b></div>
    <div className="incoming-who"><i aria-hidden="true">{initial}</i>
      <div><h2 id={titleId}>{alias.includes("어르신") ? alias : `${alias} 어르신`}</h2><p>{scheduled ? "예약된 웹 안부 전화" : "수신 미리보기"}</p></div></div>
    <dl>
      <div><dt>채널</dt><dd>웹 안부 전화</dd></div>
      <div><dt>응답 대기</dt><dd>{seconds}초</dd></div>
    </dl>
    {error && <p role="alert">{error}</p>}
    {needsRefresh && <button type="button" className="btn ghost" disabled={busy} onClick={onRefresh}>최신 수신 상태 다시 확인</button>}
    <div className="incoming-actions">
      <button className="btn ghost" type="button" disabled={busy || needsRefresh} onClick={onDecline}>거절</button>
      <button ref={answerButton} className="btn accept" type="button" disabled={busy || needsRefresh} onClick={onAnswer}>받기</button>
    </div>
  </dialog>;
}

function CallDock({ onEnd, busy }: { onEnd: () => void; busy: boolean }) {
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(Date.now());
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - since) / 1000));
  const label = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  return <div className="call-dock">
    <time>{label}</time>
    <button type="button" aria-pressed={muted} onClick={() => setMuted(value => !value)}>{muted ? "음소거 해제" : "음소거"}</button>
    <button type="button" className="end" disabled={busy} onClick={onEnd}>통화 종료</button>
  </div>;
}

export default function WebCallPage({ initialClientId, view }: { initialClientId?: string; view?: "booking" }) {
  const [plans, setPlans] = useState<SupportPlan[]>([]);
  const [clientId, setClientId] = useState("");
  const [loadingClients, setLoadingClients] = useState(true);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [autoListen, setAutoListen] = useState(false);
  const [autoSend, setAutoSend] = useState(false);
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
  const alias = plans.find((plan) => plan.client.id === clientId)?.client.alias ?? "어르신";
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

  async function schedule(kind: Creation["kind"], autoConversation = false) {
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
    if (autoConversation) { setAutoListen(true); setAutoSend(true); }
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
        void act("resume", pending, { autoListen: true, autoSend: true });
      }}>{busy === "resume" ? "이전 대화를 열고 있어요…" : "자동 대화로 이어서 통화"}</button>
      <p className="helper">{alias}의 지난 대화를 이어갑니다. 질문 뒤에 마이크가 켜지고 말씀을 마치면 답변이 전송돼요.</p>
    </>;

    if (pending) {
      if (enabled) {
        const seconds = Math.max(0, Math.ceil((Date.parse(pending.scheduled_for ?? pending.created_at) - clock) / 1000));
        return <p role="status">{pending.status !== "queued" ? "수신 상태를 확인하고 있어요…"
          : seconds > 60 ? `다음 전화는 ${callTime(pending)}에 울려요.` : `벨이 울리기까지 ${seconds}초 · 수신 화면에서 ‘받기’를 눌러 주세요.`}</p>;
      }
      return <>
        <button type="button" disabled={working} onClick={() => {
          setAutoListen(true); setAutoSend(true); enableWaiting();
        }}>{pending.status === "ringing" ? "수신 화면 열기" : "예약 전화로 자동 대화하기"}</button>
        <p className="helper">{alias}에게 예약된 전화가 있어요. ‘받기’를 누르면 자동 듣기와 답변 전송을 시작해요.</p>
      </>;
    }
    if (creationPending && busy !== "create") return <button type="button" disabled={working}
      onClick={() => void schedule(creations.current.get(clientId)?.kind ?? "test")}>같은 통화 요청 다시 확인</button>;
    return <>
      <div className="call-actions">
        <button type="button" className="call-decline" disabled>거절</button>
        <button type="button" className="call-answer" disabled={working} aria-busy={busy === "create"}
          onClick={() => void schedule("test", true)}>{busy === "create" ? "준비 중" : "받기"}</button>
      </div>
      <p className="helper">5초 뒤에 벨이 울려요. ‘받기’를 누르면 마이크가 켜지고 말씀하신 답변을 자동으로 보내요.</p>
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
    <CallDock busy={busy !== null} onEnd={() => void closeConversation()} />
  </div>;

  const incomingDialog = incoming && <IncomingCall alias={alias} seconds={remaining} scheduled={Boolean(incoming.scheduled_for)}
    action={busy} error={error} needsRefresh={syncNeeded}
    onAnswer={() => void act("answer", incoming)} onDecline={() => void act("decline", incoming)} onRefresh={() => void act("refresh")} />;
  if (view === "booking") {
    const datePart = scheduled.slice(0, 10);
    const timePart = scheduled.slice(11, 16) || "10:00";
    const upcoming = openCalls.filter(call => call.status === "queued" || call.status === "ringing" || call.status === "in_progress");
    return <main className="md-secondary md-sec-schedule schedule-page">
      <header className="md-sc-pagehead"><div><p className="md-sc-dateline">{new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(new Date())}</p><h1 ref={bookingHeading} tabIndex={-1}>안부 전화 예약</h1></div></header>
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
            <p className="md-sc-form-hint"><Icon name="clock" size={14} />이 화면을 열어 두면 예약한 시각에 수신 알림이 뜹니다.</p>
            <div className="md-sc-form-foot">
              <button className="md-sc-link" type="button" disabled={!clientId || bookingUnavailable || quickCallOccupied} onClick={() => void schedule("test", true)}>
                <Icon name="phone-in" size={16} />수신 미리보기
              </button>
              <button type="submit" className="md-sc-action" disabled={!clientId || bookingUnavailable}>
                <Icon name="check" size={16} />{busy === "create" ? "예약 중…" : "전화 예약하기"}
              </button>
            </div>
          </form>
          {bookingError && <p className="md-sc-notice is-error" role="alert">{bookingError}</p>}
          {notice && <p className="md-sc-notice" role="status">{notice}</p>}
          {error && <p className="md-sc-notice is-error" role="alert">{error}</p>}
          <div className="md-sc-form-hint">
            {enabled ? <span>예약 시각 알림이 켜져 있어요.</span> : <button type="button" className="md-sc-link" disabled={!clientId || busy !== null} onClick={enableWaiting}>예약 시각 알림 켜기</button>}
            {creationPending && busy !== "create" && <button type="button" className="md-sc-link" disabled={busy !== null || syncNeeded} onClick={() => void schedule(creations.current.get(clientId)?.kind ?? "schedule")}>같은 예약 요청 다시 확인</button>}
          </div>
          <details className="webcall-advanced"><summary>음성·알림 설정</summary>
            <fieldset className="webcall-options" disabled={busy !== null}><legend>받은 뒤 음성 설정</legend>
              <label><input type="checkbox" checked={autoListen} onChange={event => setAutoListen(event.target.checked)} />받은 뒤 자동으로 듣기</label>
              <label><input type="checkbox" checked={autoSend} onChange={event => setAutoSend(event.target.checked)} />음성으로 인식한 답변 바로 보내기</label>
            </fieldset>
            {notificationPermission === "default" && <button type="button" className="md-sc-link" disabled={notificationBusy} onClick={() => void requestNotifications()}>{notificationBusy ? "알림 권한을 기다리고 있어요" : "브라우저 수신 알림 허용하기"}</button>}
            {notificationMessage && <p role="status">{notificationMessage}</p>}
            <p className="helper">전화를 받을 때까지 이 화면을 열어 두세요. 브라우저를 닫으면 예약 알림을 보장할 수 없어요.</p>
          </details>
        </section>
        <section className="md-sc-paper md-sc-agenda">
          <header className="md-sc-section-head"><div><span className="md-sc-section-icon"><Icon name="clock" size={19} /></span><h2>예약 일정</h2></div><small>{upcoming.length}건</small></header>
          {loading && <p role="status">예약을 불러오고 있어요.</p>}
          {!loading && upcoming.length > 0 && <ol className="md-sc-timeline">{upcoming.map(call => <li key={call.id}>
            <time dateTime={call.scheduled_for ?? call.created_at}>{callTime(call)}</time>
            <div className="md-sc-booking"><strong>{alias.includes("어르신") ? alias : `${alias} 어르신`}</strong>
              {call.status !== "in_progress" && <button className="md-sc-cancel" type="button" onClick={() => setCancelling(call.id)} aria-label={alias + " 예약 취소"}>취소</button>}
            </div>
            <p className="helper">{labels[call.status]}{enabled ? "" : " · 알림을 받으려면 예약 시각 알림을 켜 주세요."}</p>
            {call.status === "in_progress" && <div className="md-sc-confirm"><button type="button" disabled={busy !== null || syncNeeded} onClick={() => { enableWaiting(); void act("resume", call); }}>이어서 통화</button>
              <button type="button" disabled={busy !== null || syncNeeded} onClick={() => void act("close", call)}>통화 종료</button></div>}
            {cancelling === call.id && <div className="md-sc-confirm"><p>이 예약을 취소할까요?</p><div>
              <button type="button" onClick={() => setCancelling(null)}>유지</button>
              <button type="button" disabled={busy !== null || syncNeeded} onClick={() => { setCancelling(null); void act("cancel", call); }}>예약 취소</button>
            </div></div>}
          </li>)}</ol>}
          {!loading && upcoming.length === 0 && <div className="md-sc-agenda-empty"><Icon name="calendar" size={24} /><strong>예정된 전화가 없습니다</strong></div>}
          {calls.length > 0 && <p className="helper"><a href="#/calls">최근 통화는 통화·면담에서 확인합니다.</a></p>}
        </section>
      </div>
      {incomingDialog}
    </main>;
  }

  return <main className="webcall-page md-secondary md-call-lobby">
    <header className="md-sc-pagehead">
      <div><p className="md-sc-dateline">웹 안부 전화</p><h1>전화 받기</h1></div>
      <a className="md-sc-action" href="#/call?view=booking">전화 일정</a>
    </header>
    {notice && <p className="webcall-notice" role="status">{notice}</p>}
    <div className="webcall-panels">
    <section className="webcall-setup" aria-label="웹 음성 안부 설정">
      <div className="receiver-face">
        <span className="call-avatar" aria-hidden="true">{(() => { const parts = alias.trim().split(/\s+/); const last = parts[parts.length - 1]; return parts.length > 1 && last && last.length <= 2 ? last : (alias.trim().slice(0, 1) || "어"); })()}</span>
        {loadingClients ? <p role="status">대상자를 불러오고 있어요…</p> : plans.length === 0 ? <p>등록된 대상자가 없어요.</p> : <>
          <label className="call-person-label" htmlFor="webcall-client">안부를 나눌 분</label>
          <select id="webcall-client" className="call-person" value={clientId} disabled={busy !== null || (enabled && pending !== null)}
            onChange={(event) => {
              setHistoryReady(false); setLoading(true); setCalls([]); setEnabled(false); setClientId(event.target.value);
            }}>
            <option value="" disabled>대상자를 선택해 주세요</option>
            {plans.map((plan) => <option key={plan.client.id} value={plan.client.id}>{plan.client.alias}</option>)}
          </select>
        </>}
        {clientId && <span className="webcall-reception" data-enabled={enabled} role="status">
          {enabled ? <Bell aria-hidden="true" size={18} /> : <BellOff aria-hidden="true" size={18} />}
          {enabled ? "안부 전화 수신 대기" : "수신 대기 꺼짐"}
        </span>}
      </div>
      <div className="receiver-controls">
      {!loadingClients && plans.length > 0 && <>
        {pending && enabled && <p className="helper">다른 분을 선택하려면 ‘음성·예약 설정’에서 수신 대기를 꺼 주세요.</p>}
        <div className="webcall-start">
          {primaryCallControl()}
          {error && <p role="alert">{error}</p>}
        </div>
      </>}
      </div>
      {!loadingClients && plans.length > 0 && (
        <details className="webcall-advanced"><summary><Settings2 aria-hidden="true" size={19} />음성·예약 설정<ChevronDown className="webcall-disclosure" aria-hidden="true" size={18} /></summary>
        <fieldset className="webcall-options" disabled={busy !== null}><legend>받은 뒤 음성 설정</legend>
          <label><input type="checkbox" checked={autoListen} onChange={(event) => setAutoListen(event.target.checked)} />받은 뒤 자동으로 듣기</label>
          <label><input type="checkbox" checked={autoSend} onChange={(event) => setAutoSend(event.target.checked)} />음성으로 인식한 답변 바로 보내기</label>
          <p className="helper">전화처럼 이어서 대화하려면 두 항목을 선택하세요. ‘받기’나 ‘이어서 통화’를 누른 뒤에만 선택한 설정으로 마이크를 사용해요.</p>
          <button type="button" className="secondary" disabled={bookingUnavailable || quickCallOccupied} onClick={() => void schedule("test")}>5초 뒤 시험 전화 받기</button>
          {quickCallOccupied && <p className="helper">{pending?.status === "in_progress" ? "통화가 끝나면 시험 전화를 받을 수 있어요." : "곧 받을 전화가 있어요."}</p>}
        </fieldset>
        <div className="webcall-waiting-state" role="status"><span className={`webcall-dot${enabled ? " enabled" : ""}`} aria-hidden="true" />
          {enabled ? "이 화면에서 안부 전화를 기다리고 있어요" : "대기 꺼짐 · 벨소리와 마이크를 사용하지 않아요"}</div>
        <div className="webcall-actions"><button type="button" disabled={!clientId || loadingClients || enabled || busy !== null} onClick={enableWaiting}>안부 전화 대기 켜기</button>
          {enabled && <button type="button" className="secondary" disabled={busy !== null} onClick={() => { setEnabled(false); stopTones(); setNotice("수신 대기를 껐어요. 저장된 예약은 남아 있고, 대기를 다시 켜면 확인해요."); }}>대기 끄기</button>}
        </div>
        <p className="webcall-limitation">이 화면을 열어둔 동안 수신할 수 있어요. 브라우저를 닫거나 기기 화면을 잠그면 벨소리·예약 알림을 보장할 수 없어요.</p>
        <div className="webcall-notifications"><p>브라우저 알림을 허용하면 다른 화면을 보고 있을 때도 수신 안내를 받을 수 있어요. 알림 없이도 이 화면에서 받을 수 있어요.</p>
          {notificationPermission === "default" && <button type="button" className="secondary" aria-busy={notificationBusy} disabled={notificationBusy} onClick={() => void requestNotifications()}>{notificationBusy ? "알림 권한 선택을 기다리고 있어요…" : "브라우저 수신 알림 허용하기"}</button>}
          {notificationMessage && <p role="status">{notificationMessage}</p>}
          {notificationPermission === "granted" && <p className="helper">브라우저 알림 허용됨 · 대기를 켰을 때만 안내해요.</p>}
          {notificationPermission === "denied" && <p className="helper">브라우저 알림이 차단되어 있어요. 이 화면의 벨소리와 수신 창으로 알려드려요.</p>}
          {notificationPermission === "unsupported" && <p className="helper">이 브라우저에서는 화면의 벨소리와 수신 창을 이용해 주세요.</p>}
        </div>
        </details>
      )}
    </section>
    {error && plans.length === 0 && <div className="webcall-error"><p role="alert">{error}</p>
      {plans.length === 0 && <button type="button" className="secondary" onClick={() => setRetry((value) => value + 1)}>대상자 다시 불러오기</button>}</div>}
    {clientId && <>
      <section className="webcall-booking" aria-label="웹 안부 예약"><h2 ref={bookingHeading} tabIndex={-1} className="webcall-section-title"><span className="webcall-section-icon"><CalendarClock aria-hidden="true" size={23} /></span>안부 전화 예약</h2>
        <label htmlFor="webcall-time">예약 날짜와 시각</label>
        <input id="webcall-time" type="datetime-local" value={scheduled} disabled={busy !== null || creationPending}
          aria-describedby="webcall-schedule-help"
          onChange={(event) => { setScheduled(event.target.value); setBookingError(""); }} />
        <p id="webcall-schedule-help" className="helper">이 기기의 시간으로 30일 안에 예약할 수 있어요. 전화를 받을 때까지 이 화면을 열어 두세요.</p>
        <div className="webcall-actions"><button type="button" className="webcall-book" disabled={bookingUnavailable}
          aria-busy={busy === "create" && creations.current.get(clientId)?.kind === "schedule"} onClick={() => void schedule("schedule")}>
          {busy === "create" && creations.current.get(clientId)?.kind === "schedule" ? "예약 중…" : "선택한 시각에 예약"}</button>
          {creationPending && busy !== "create" && <button type="button" className="secondary" disabled={busy !== null || syncNeeded} onClick={() => void schedule(creations.current.get(clientId)?.kind ?? "schedule")}>같은 예약 요청 다시 확인</button>}
        </div>
        {bookingError && <p role="alert" className="webcall-error">{bookingError}</p>}
        {(!historyReady || syncNeeded) && (loading ? <p role="status">예약을 불러오고 있어요…</p>
          : <button type="button" className="secondary" disabled={busy !== null} onClick={() => void act("refresh")}>예약 상태 다시 확인</button>)}
        {openCalls.some((call) => call.status === "queued" || call.status === "ringing") && <div>
          <p className="helper">{enabled ? "예약 시각에 벨을 받으려면 이 화면을 열어 두세요. 다시 열면 수신 대기를 켜 주세요."
            : "예약은 저장돼 있어요. 이 화면에서 벨을 받으려면 수신 대기를 켜 주세요."}</p>
          {!enabled && <button type="button" disabled={busy !== null} onClick={enableWaiting}>예약 전화 대기 켜기</button>}
        </div>}
        {openCalls.map((call) => <div key={call.id} className="webcall-pending"><h3>{labels[call.status]}</h3>
          <p><time dateTime={call.scheduled_for ?? call.created_at}>{callTime(call)}</time> · {alias}</p>
          {call.status === "in_progress" ? <>
            <button type="button" className="secondary" disabled={busy !== null || syncNeeded} onClick={() => { enableWaiting(); void act("resume", call); }}>선택한 음성 설정으로 이어서 통화</button>
            <button type="button" className="secondary" disabled={busy !== null || syncNeeded} onClick={() => void act("close", call)}>통화 종료</button></>
            : <button type="button" className="secondary" disabled={busy !== null || syncNeeded} onClick={() => void act("cancel", call)}>예약 취소</button>}
        </div>)}
      </section>
      <section className="webcall-log" aria-label="최근 웹 통화"><div className="webcall-history-heading"><h2 className="webcall-section-title"><span className="webcall-section-icon"><History aria-hidden="true" size={23} /></span>최근 웹 통화</h2><button type="button" className="secondary"
        disabled={busy !== null || loading} onClick={() => void act("refresh")}><RefreshCw aria-hidden="true" size={16} />{syncNeeded ? "최신 상태 확인 후 다시 시도" : "통화 이력 새로고침"}</button></div>
        {loading && <p role="status">웹 통화 이력을 불러오고 있어요…</p>}
        {!loading && calls.length === 0 && <p>아직 웹 통화 이력이 없어요.</p>}
        <ul className="webcall-history">{calls.slice(0, 10).map((call) => <li key={call.id}>
          <div className="webcall-history-record">
            <div className="webcall-history-meta"><strong data-status={call.status}>{labels[call.status]}</strong>
              <time dateTime={call.scheduled_for ?? call.created_at}>{callTime(call)}</time></div>
            {call.status === "no_answer" && <p>{call.session_id ? "대화 중 응답이 없어 종료했어요." : "수신 중 전화를 받지 않았어요. 마이크는 켜지지 않았어요."}</p>}
            <p className="helper">{call.recording_note}</p>
          </div>
          {call.session_id && <a href={reportLink(call.session_id)}>{waiting(call) ? "진행 기록 보기" : "면담 결과지 보기"}</a>}
        </li>)}</ul>
      </section>
    </>}
    </div>
    {incomingDialog}
  </main>;
}
