import { useEffect, useRef, useState } from "react";
import { apiErrorMessage, apiErrorStatus, getSession, retrySessionExtraction } from "./api";
import type { DomainSpec, SessionView } from "./api";
import SessionChecklist from "./SessionChecklist";
import { createDemoCall, endDemoCall, getCall, getClientCalls, getPhoneStatus, replyToDemoCall, reportCallSilence, startDemoCall } from "./phone-api";
import type { CallDetail, CallRecord, CallStatus, PhoneStatus } from "./phone-api";
import { extractionMessage, formatStartTime } from "./presentation";
import { recordsLink, staffLink, webCallLink } from "./route";
import { Icon } from "./icons";
import "./call-history.css";
import "./client-actions.css";

const callLabels: Record<CallStatus, string> = {
  queued: "연결 대기", ringing: "수신 중", in_progress: "통화 중", completed: "통화 완료", stopped: "중간 종료",
  no_answer: "무응답", escalated: "응급 안내 후 종료", cancelled: "연결 취소",
};
const callLabel = (call: CallRecord) => call.mode === "web" && call.status === "queued" ? "웹 통화 예약 대기"
  : call.mode === "web" && call.status === "no_answer" && !call.session_id ? "받지 않음" : callLabels[call.status];
type Action = "open" | "create" | "start" | "reply" | "end" | "silence" | "refresh" | "extraction";
function duration(seconds: number | null) {
  if (seconds === null) return "—";
  const whole = Math.floor(seconds);
  return whole < 60 ? `${whole}초` : `${Math.floor(whole / 60)}분 ${whole % 60}초`;
}

export default function CallHistoryPanel({ clientId, alias, domains, sessions = [], onSessionUpdate, onOpenSession }: {
  clientId: string; alias: string; domains: DomainSpec[]; sessions?: SessionView[]; onSessionUpdate?: (session: SessionView) => void;
  onOpenSession?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState<PhoneStatus | null>(null);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [filter, setFilter] = useState<"all" | "web" | "demo">("all");
  const [loadedDetail, setDetail] = useState<CallDetail | null>(null);
  // Fact corrections made in the session view also apply to this call's checklist.
  const detail = loadedDetail?.session ? {
    ...loadedDetail, session: sessions.find((session) => session.id === loadedDetail.session?.id) ?? loadedDetail.session,
  } : loadedDetail;
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<Action | null>(null);
  const [retry, setRetry] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const answers = useRef(new Map<string, string>());
  const creationIds = useRef(new Map<string, string>());
  const updateCallback = useRef(onSessionUpdate);
  updateCallback.current = onSessionUpdate;
  const hasDraft = [...answers.current.values()].some((value) => value.trim());

  useEffect(() => {
    if (!hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDraft]);

  useEffect(() => {
    operation.current?.abort(); operation.current = null;
    setPhone(null); setCalls([]); setDetail(null); setAnswer(""); setError(null); setListError(null);
    setNotice(""); setConflict(false); setBusy(null);
    return () => { operation.current?.abort(); operation.current = null; };
  }, [clientId]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true); setListError(null);
    void Promise.all([getPhoneStatus(controller.signal), getClientCalls(clientId, controller.signal)])
      .then(([status, history]) => { if (!controller.signal.aborted) { setPhone(status); setCalls(history); } })
      .catch((reason) => { if (!controller.signal.aborted) setListError(apiErrorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [clientId, open, retry]);

  const selectedId = detail?.call.id;
  const sessionId = detail?.session?.id;
  const extraction = detail?.session?.extraction;
  useEffect(() => {
    if (!open || !selectedId || !sessionId || extraction !== "pending") return;
    const controller = new AbortController();
    const deadline = Date.now() + 120_000;
    let timer: number | undefined;
    async function poll() {
      try {
        const session = await getSession({ sessionId: sessionId!, signal: controller.signal });
        if (controller.signal.aborted) return;
        setDetail((current) => current && current.call.id === selectedId ? { ...current, session } : current);
        updateCallback.current?.(session);
        if (session.extraction === "pending" && Date.now() < deadline) timer = window.setTimeout(() => void poll(), 2000);
      } catch { /* The saved call remains visible; its explicit refresh retries the read. */ }
    }
    timer = window.setTimeout(() => void poll(), 1200);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [open, selectedId, sessionId, extraction]);

  function apply(next: CallDetail) {
    if (next.call.client_id !== clientId) throw new Error("통화의 대상자가 일치하지 않아요. 이력을 다시 불러와 주세요.");
    setDetail(next);
    setCalls((current) => [next.call, ...current.filter((call) => call.id !== next.call.id)]
      .sort((first, second) => second.created_at.localeCompare(first.created_at)));
    if (next.session) updateCallback.current?.(next.session);
  }
  function changeAnswer(value: string) {
    setAnswer(value);
    if (detail) answers.current.set(detail.call.id, value);
  }
  function leaveAnswer() {
    return !answer.trim() || window.confirm("아직 보내지 않은 모의 답변이 있어요. 입력을 닫고 연결된 안부로 이동할까요?");
  }
  async function choose(call: CallRecord) {
    if (operation.current || busy) return;
    const controller = new AbortController(); operation.current = controller;
    setBusy("open"); setError(null); setNotice("");
    try {
      const latest = await getCall(call.id, controller.signal);
      if (controller.signal.aborted) return;
      apply(latest); setAnswer(answers.current.get(call.id) ?? ""); setConflict(false);
    } catch (reason) { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); }
    finally { if (operation.current === controller) { operation.current = null; setBusy(null); } }
  }
  async function act(action: Exclude<Action, "open" | "extraction">) {
    if (operation.current || busy || (action !== "create" && !detail)) return;
    if (action === "reply" && (!answer.trim() || Array.from(answer).length > 500 || conflict)) return;
    const controller = new AbortController(); operation.current = controller;
    setBusy(action); setError(null); setNotice("");
    const call = detail?.call;
    if (call?.mode === "web" && action !== "refresh" && action !== "create") {
      operation.current = null; setBusy(null); return;
    }
    try {
      let next: CallDetail;
      if (action === "create") {
        if (!phone?.demo_available) return;
        let id = creationIds.current.get(clientId);
        if (!id) { id = crypto.randomUUID(); creationIds.current.set(clientId, id); }
        next = await createDemoCall(clientId, id, controller.signal);
      } else if (action === "start") next = await startDemoCall(call!, controller.signal);
      else if (action === "reply") next = await replyToDemoCall(call!, answer.trim(), controller.signal);
      else if (action === "end") next = await endDemoCall(call!, controller.signal);
      else if (action === "silence") next = await reportCallSilence(call!, controller.signal);
      else next = await getCall(call!.id, controller.signal);
      if (controller.signal.aborted) return;
      apply(next); setConflict(false);
      if (action === "create") {
        creationIds.current.delete(clientId); setAnswer(answers.current.get(next.call.id) ?? "");
        setNotice("모의 통화 이력을 만들었어요. 실제 전화는 걸리지 않습니다.");
      } else if (action === "reply") {
        answers.current.delete(next.call.id); setAnswer("");
      } else if (action === "refresh") setNotice("최신 통화 이력을 불러왔어요. 입력한 답변은 그대로 남아 있어요.");
      else if (action === "start") setNotice("모의 텍스트 통화를 연결했어요. 어르신 역할의 답변을 입력해 주세요.");
      else if (action === "silence") setNotice("대화 중 응답이 없는 상황을 시연했어요. 실제 전화의 미수신 상태는 아닙니다.");
      else setNotice("모의 통화를 마쳤어요. 연결된 안부에서 내용 정리와 근거를 확인할 수 있어요.");
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (apiErrorStatus(reason) === 409) {
        setConflict(true); setError("통화 이력이 다른 곳에서 바뀌었어요. 최신 이력을 불러온 뒤 입력한 답변을 확인해 주세요.");
      } else setError(apiErrorMessage(reason));
    } finally { if (operation.current === controller) { operation.current = null; setBusy(null); } }
  }
  async function retryExtraction() {
    if (!detail?.session || operation.current || busy) return;
    const controller = new AbortController(); operation.current = controller;
    setBusy("extraction"); setError(null);
    try {
      const session = await retrySessionExtraction({ sessionId: detail.session.id, signal: controller.signal });
      if (controller.signal.aborted) return;
      setDetail((current) => current && current.call.id === detail.call.id ? { ...current, session } : current);
      updateCallback.current?.(session);
    } catch (reason) { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); }
    finally { if (operation.current === controller) { operation.current = null; setBusy(null); } }
  }
  const ongoing = detail?.call.mode === "demo" && detail.call.status === "in_progress" && detail.session?.awaiting_reply === true;
  const overLimit = Array.from(answer).length > 500;
  const filtered = filter === "all" ? calls : calls.filter((call) => call.mode === filter);

  return <section className="client-action-section call-history" aria-label="전화 안부와 통화 이력">
    <h2>전화 안부와 통화 이력</h2>
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="phone-history-toggle"><span>통화 이력과 연결 설정</span><Icon name="chevron-down" size={16}/></summary>
      <p><a className="phone-evidence-link" href={webCallLink(clientId)}>웹 전화 알림 설정 <Icon name="arrow-up-right" size={14}/></a></p>
      {loading && <p role="status">통화 이력을 불러오고 있어요…</p>}
      {listError && <div><p role="alert">{listError}</p><button type="button" className="secondary" disabled={loading}
        onClick={() => setRetry((value) => value + 1)}>통화 이력 다시 불러오기</button></div>}
      {phone && <>
        <div className="phone-connection"><span className="badge">일반 전화 서비스 미연결</span><p>{phone.message}</p>
          <p className="helper">일반 전화번호 발신은 아직 연결되지 않았어요. 웹 음성 안부와 모의 텍스트 통화는 별도로 이용할 수 있어요.</p></div>
        <div className="phone-actions">
          <button type="button" className="secondary" disabled>실제 전화 발신 · 연결 준비 중</button>
          {phone.demo_available && <button type="button" disabled={busy !== null} onClick={() => void act("create")}>
            {busy === "create" ? "시연 이력을 만들고 있어요…" : "새 모의 전화 시연"}</button>}
          <button type="button" className="secondary" disabled={loading || busy !== null} onClick={() => setRetry((value) => value + 1)}>통화 이력 새로고침</button>
        </div>
        {!phone.demo_available && <p>모의 통화는 시연 모드에서 사용할 수 있어요.</p>}
      </>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status" className="phone-notice">{notice}</p>}
      {!loading && !listError && <div className="phone-history-list">
        <div className="phone-history-tools">
          <h3>저장된 통화 {filtered.length}건</h3>
          <label htmlFor={`phone-history-filter-${clientId}`}>통화 종류</label>
          <select id={`phone-history-filter-${clientId}`} value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
            <option value="all">전체 통화</option><option value="web">웹 음성 안부</option><option value="demo">모의 텍스트 통화</option>
          </select>
        </div>
        {filtered.length === 0 ? <p>이 종류의 저장된 통화 이력이 없어요.</p> : <ul>
          {filtered.map((call) => <li key={call.id}><button type="button" className="secondary" disabled={busy !== null}
            aria-pressed={detail?.call.id === call.id} onClick={() => void choose(call)}>
            <span className="phone-row-title"><time dateTime={call.created_at}>{formatStartTime(call.created_at)}</time><span className="badge">{call.mode === "web" ? "웹 음성 안부" : "모의 통화"}</span></span>
            <span>{callLabel(call)} · {duration(call.duration_seconds)}</span>
          </button></li>)}
        </ul>}
      </div>}
      {detail && <article className="phone-detail" aria-label="선택한 통화">
        <div className="phone-detail-heading"><h3>{callLabel(detail.call)}</h3><span className="badge">{detail.call.mode === "web" ? "웹 음성 안부" : "모의 텍스트 통화"}</span></div>
        <p className="phone-call-id">통화 번호 {detail.call.id}</p>
        <dl><dt>준비 시각</dt><dd>{formatStartTime(detail.call.created_at)}</dd><dt>연결 시각</dt><dd>{detail.call.started_at ? formatStartTime(detail.call.started_at) : "연결 전"}</dd>
          <dt>종료 시각</dt><dd>{detail.call.ended_at ? formatStartTime(detail.call.ended_at) : "종료 전"}</dd><dt>통화 길이</dt><dd>{duration(detail.call.duration_seconds)}</dd></dl>
        <p className="phone-recording">{detail.call.recording_note}</p>
        {detail.call.mode === "web" && <p><a className="phone-evidence-link" href={webCallLink(clientId)}>웹 통화 예약·수신 화면 열기</a></p>}
        <div className="phone-actions">
          {detail.call.mode === "demo" && detail.call.status === "queued" && <button type="button" disabled={busy !== null || conflict} onClick={() => void act("start")}>모의 통화 연결하기</button>}
          {detail.call.mode === "demo" && (detail.call.status === "queued" || detail.call.status === "in_progress") && <button type="button" className="secondary" disabled={busy !== null || conflict}
            onClick={() => void act("end")}>{detail.call.status === "queued" ? "연결 취소" : "모의 통화 종료"}</button>}
          <button type="button" className="secondary" disabled={busy !== null} onClick={() => void act("refresh")}>선택한 통화 최신 이력 불러오기</button>
          {ongoing && <button type="button" className="secondary" disabled={busy !== null || conflict} onClick={() => void act("silence")}>시연: 대화 중 응답 없음</button>}
        </div>
        {detail.session && <>
          {!detail.session.awaiting_reply && <a className="phone-evidence-link" href={recordsLink({ sessionId: detail.session.id, clientId, from: "calls" })}
            onClick={event => { if (!leaveAnswer()) event.preventDefault(); }}>면담 기록 검토</a>}
          {!detail.session.awaiting_reply && <SessionChecklist key={detail.session.id} session={detail.session} domains={domains} />}
          <details className="phone-transcript-panel" key={`${detail.call.id}-${ongoing ? "live" : "review"}`} open={!!ongoing}>
            <summary>통화 대화 원문 <span>{detail.session.turns.length}개 발화</span></summary>
            <ol className="phone-transcript" aria-label={detail.call.mode === "web" ? "웹 음성 안부 대화 원문" : "모의 전화 대화 원문"}>{detail.session.turns.map((turn) => <li key={turn.index} className={`phone-turn-${turn.speaker}`}>
              <strong>{turn.speaker === "ai" ? "돌봄이음" : detail.call.mode === "web" ? alias : `${alias} · 시연 입력`}</strong><p>{turn.text}</p>
            </li>)}</ol>
          </details>
          {ongoing && <form onSubmit={(event) => { event.preventDefault(); void act("reply"); }}>
            <label htmlFor={`phone-answer-${detail.call.id}`}>모의 통화 답변</label>
            <textarea id={`phone-answer-${detail.call.id}`} value={answer} rows={2} maxLength={1000} disabled={busy !== null} readOnly={conflict}
              onChange={(event) => changeAnswer(event.target.value)} placeholder="어르신 역할의 답변을 입력해 주세요" />
            <p className={overLimit ? "phone-limit-error" : "helper"}>{Array.from(answer).length}/500자 · 실제 전화로 전송되지 않습니다.</p>
            <button type="submit" disabled={busy !== null || conflict || !answer.trim() || overLimit}>{busy === "reply" ? "다음 답변을 준비하고 있어요…" : "모의 답변 보내기"}</button>
          </form>}
          {!ongoing && answer.trim() && <div className="phone-unsent"><h4>보내지 않은 답변</h4><p>{answer}</p><p className="helper">통화가 끝나 이 답변은 전송하지 않았어요.</p></div>}
          {(detail.session.extraction !== "done" || detail.session.rejected_facts > 0) && <p role="status">{extractionMessage(detail.session)}</p>}
          {(detail.session.extraction === "failed" || (detail.session.extraction === "pending" && detail.session.extraction_note)) && <button
            type="button" className="secondary" disabled={busy !== null} onClick={() => void retryExtraction()}>통화 내용 다시 정리하기</button>}
          <a className="phone-evidence-link" href={staffLink(detail.session.id)} onClick={(event) => {
            if (!leaveAnswer()) event.preventDefault();
            else if (detail.session) onOpenSession?.(detail.session.id);
          }}>연결된 안부의 사실·근거·알림 확인</a>
        </>}
        <details className="phone-timeline"><summary>통화 상태 이력 {detail.call.events.length}건</summary>
          <ol>{detail.call.events.map((event) => <li key={event.id}><time dateTime={event.at}>{formatStartTime(event.at)}</time><p>{event.note}</p></li>)}</ol>
        </details>
      </article>}
    </details>
  </section>;
}
