import { useEffect, useState } from "react";
import { apiErrorMessage, getSession } from "./api";
import { detailWhen } from "./callInbox";
import { contactCategory } from "./contactFilters";
import { bookingLink, channels, contactStatus } from "./contactPresentation";
import { Icon } from "./icons";
import { getCall, type CallHistoryRow } from "./phone-api";
import { recordsLink, webCallLink, type CallFilter } from "./route";
import "./call-detail.css";

type ContactEvent = { id: string; at: string; note: string };
type ContactDetails = { events: ContactEvent[]; duration: number | null; scheduledFor: string | null };
type Result = { data: ContactDetails } | { error: string } | null;
type Props = { row: CallHistoryRow; clientId: string | null; filter: CallFilter; day: string | null };

async function getContactDetails(callId: string | null, sessionId: string | null, signal: AbortSignal): Promise<ContactDetails> {
  if (callId) {
    const { call } = await getCall(callId, signal);
    return {
      events: call.events.filter(event => event.type !== "session_updated"),
      duration: call.duration_seconds,
      scheduledFor: call.scheduled_for,
    };
  }
  if (!sessionId) throw new Error("연락 이력을 찾을 수 없습니다.");
  const session = await getSession({ sessionId, signal });
  const events: ContactEvent[] = [];
  if (session.started_at) events.push({ id: "start", at: session.started_at, note: "글 안부를 시작했어요." });
  if (session.ended_at) events.push({ id: "end", at: session.ended_at, note: "글 안부를 마쳤어요." });
  return { events, duration: null, scheduledFor: null };
}

export default function ContactDetail({ row, clientId, filter, day }: Props) {
  const [result, setResult] = useState<Result>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getContactDetails(row.call_id, row.session_id, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult({ data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ error: apiErrorMessage(error) }); });
    return () => controller.abort();
  }, [row.call_id, row.session_id, attempt]);

  const details = result && "data" in result ? result.data : null;
  const duration = details?.duration;
  const isText = row.channel === "checkin";
  const scheduled = row.state === "scheduled";
  const when = scheduled ? details?.scheduledFor ?? row.occurred_at : row.occurred_at;
  const canReceive = row.channel === "web" && (scheduled || contactCategory(row.state) === "active");
  const hasRecord = row.session_id && (row.review_status || row.state === "completed" || row.state === "stopped" || row.state === "escalated");

  return <article className="cl-doc">
    <header className="cl-identity">
      <span className="cl-channel-icon" aria-hidden="true"><Icon name={row.channel === "visit" ? "people" : isText ? "message" : "phone"} size={21} /></span>
      <div className="cl-person">
        <h2>{row.alias}</h2>
        <p>{channels[row.channel]}</p>
      </div>
      <span className="cl-state" data-state={row.state}>{contactStatus(row)}</span>
    </header>

    <dl className="cl-detail-facts">
      <div><dt>{scheduled ? "예약 시각" : row.channel === "visit" ? "면담 일시" : isText ? "대화 일시" : "통화 일시"}</dt>
        <dd><time dateTime={when ?? undefined}>{detailWhen(when)}</time></dd></div>
      {details?.scheduledFor && !scheduled && <div><dt>예약 시각</dt>
        <dd><time dateTime={details.scheduledFor}>{detailWhen(details.scheduledFor)}</time></dd></div>}
      {typeof duration === "number" && <div><dt>통화 시간</dt>
        <dd>{duration >= 60 && Math.floor(duration / 60) + "분 "}{Math.floor(duration) % 60}초</dd></div>}
    </dl>

    <div className="cl-detail-actions">
      {canReceive && <a className="ci-primary" href={webCallLink(row.client_id)}>
        <Icon name="phone-in" size={15} />수신 화면 열기
      </a>}
      {row.session_id && hasRecord && <a className={canReceive ? "ci-secondary" : "ci-primary"}
        href={recordsLink({ sessionId: row.session_id, clientId, from: "calls", callFilter: filter, callDay: day })}>
        <Icon name="file" size={15} />{row.review_status ? "면담 기록 열기" : "면담 항목 보기"}
      </a>}
      <a className="ci-secondary" href={bookingLink(row.client_id)}><Icon name="calendar" size={15} />이 대상자 예약</a>
    </div>

    <section className="cl-timeline">
      <h3>{isText ? "대화 경과" : "통화 경과"}</h3>
      {!result && <p className="ci-muted" role="status">연락 이력을 불러오는 중입니다.</p>}
      {result && "error" in result && <p className="ci-feedback" role="alert">{result.error}{" "}
        <button type="button" onClick={() => { setResult(null); setAttempt(n => n + 1); }}>다시 불러오기</button>
      </p>}
      {details && (details.events.length ? <ol>{details.events.map(event => <li key={event.id}>
        <time dateTime={event.at}>{detailWhen(event.at)}</time>
        <p>{event.note}</p>
      </li>)}</ol> : <p className="ci-muted">저장된 경과가 없습니다.</p>)}
    </section>
  </article>;
}
