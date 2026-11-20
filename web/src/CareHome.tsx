import { useEffect, useState } from "react";
import { needsReview } from "./callInbox";
import { openHash } from "./desk-links";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import "./secondary.css";

const longDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "long",
});
const shortDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
const dayLabel = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short" });
const clock = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const upcomingStates = new Set(["scheduled", "queued", "ringing"]);

function stamp(row: CallHistoryRow) {
  return row.occurred_at ?? "";
}
function statusText(row: CallHistoryRow) {
  if (row.review_status === "pending") return "검토 대기";
  if (row.review_status === "draft") return "임시저장";
  if (row.review_status === "approved") return "승인 완료";
  if (row.state === "no_answer") return "부재중";
  if (upcomingStates.has(row.state)) return "예정";
  return "통화";
}
function tone(row: CallHistoryRow) {
  if (row.review_status === "pending") return "pending";
  if (row.review_status === "draft") return "draft";
  if (row.review_status === "approved") return "approved";
  if (row.state === "no_answer") return "missed";
  return "";
}

export function CareHome() {
  const [rows, setRows] = useState<CallHistoryRow[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(list => {
      if (!controller.signal.aborted) setRows(list);
    }).catch(() => { if (!controller.signal.aborted) setRows([]); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const previous = document.title;
    document.title = "업무 홈 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);
  const ordered = [...(rows ?? [])].sort((a, b) => stamp(b).localeCompare(stamp(a)));
  const toReview = ordered.filter(needsReview);
  const upcoming = [...(rows ?? [])].filter(row => upcomingStates.has(row.state) && row.occurred_at && Date.parse(row.occurred_at) > Date.now())
    .sort((a, b) => stamp(a).localeCompare(stamp(b)));
  const queue = showAll || !toReview.length ? ordered : toReview;

  return <main className="md-secondary md-sec-home">
    <header className="md-sc-pagehead">
      <div><p className="md-sc-dateline">{longDate.format(new Date())}</p><h1>오늘의 돌봄 업무</h1></div>
      <a className="md-sc-action" href="#/call?view=booking"><Icon name="calendar" size={16} />전화 예약</a>
    </header>
    <div className="md-sc-layout">
      <section className="md-sc-paper md-sc-queue">
        <header className="md-sc-section-head">
          <div><span className="md-sc-section-icon"><Icon name="inbox" size={19} /></span><h2>업무 목록</h2></div>
          <a className="md-sc-link" href={toReview.length ? "#/calls?pending=1" : "#/calls"}>통화 목록 <Icon name="chevron-right" size={15} /></a>
        </header>
        <div className="md-sc-switch" aria-label="업무 범위">
          <button type="button" aria-pressed={!showAll && toReview.length > 0} onClick={() => setShowAll(false)} disabled={!toReview.length}>검토할 면담 <strong>{toReview.length}</strong></button>
          <button type="button" aria-pressed={showAll || !toReview.length} onClick={() => setShowAll(true)}>전체 연락 <strong>{ordered.length}</strong></button>
        </div>
        {rows === null && <p className="md-sc-empty" role="status">통화를 불러오고 있어요.</p>}
        {rows && queue.length > 0 && <ul className="md-sc-records">
          {queue.slice(0, 6).map(row => <li key={(row.call_id ?? row.session_id) + "-home"}>
            <a href={row.session_id ? openHash(row.session_id, null, "calls", needsReview(row) ? "pending" : "all") : "#/calls"}>
              <span className="md-sc-date"><strong>{row.occurred_at ? shortDate.format(new Date(row.occurred_at)) : "—"}</strong><small>{row.occurred_at ? clock.format(new Date(row.occurred_at)) : ""}</small></span>
              <span className="md-sc-person"><b>{row.alias.includes("어르신") ? row.alias : `${row.alias} 어르신`}</b><small>{row.channel === "checkin" ? "글 안부 대화" : row.channel === "demo" ? "모의 통화" : "웹 안부 전화"}</small></span>
              <span className={"md-sc-state" + (tone(row) ? " is-" + tone(row) : "")}>{statusText(row)}</span>
              <Icon name="chevron-right" size={16} />
            </a>
          </li>)}
        </ul>}
        {rows && queue.length === 0 && <p className="md-sc-empty">아직 등록된 통화가 없습니다.</p>}
      </section>
      <aside className="md-sc-paper md-sc-agenda">
        <header className="md-sc-section-head">
          <div><span className="md-sc-section-icon"><Icon name="calendar" size={19} /></span><h2>예정된 전화</h2></div>
        </header>
        {rows && upcoming.length > 0 && <ol className="md-sc-timeline">{upcoming.slice(0, 4).map(row => <li key={(row.call_id ?? row.session_id) + "-next"}>
          <time dateTime={row.occurred_at ?? undefined}>{row.occurred_at ? dayLabel.format(new Date(row.occurred_at)) : "시각 미기록"} <b>{row.occurred_at ? clock.format(new Date(row.occurred_at)) : ""}</b></time>
          <strong>{row.alias.includes("어르신") ? row.alias : `${row.alias} 어르신`}</strong>
        </li>)}</ol>}
        {rows && upcoming.length === 0 && <div className="md-sc-agenda-empty"><Icon name="calendar" size={24} /><strong>예정된 전화가 없습니다</strong><p>다음 안부 통화 시간을 정해 보세요.</p></div>}
        {rows === null && <p className="md-sc-empty" role="status">일정을 확인하고 있어요.</p>}
        <a className="md-sc-outline md-sc-wide" href="#/call?view=booking"><Icon name="calendar" size={15} />예약 일정 열기</a>
      </aside>
    </div>
  </main>;
}
