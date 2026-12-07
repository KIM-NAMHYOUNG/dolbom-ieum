import { useEffect, useState } from "react";
import { callResultLabel, groupCalls, needsReview, reviewAction, rowKey } from "./callInbox";
import { callsLink, recordsLink } from "./route";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";

const clock = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const shortDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
const longDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "full" });
const upcomingStates = new Set(["scheduled", "queued", "ringing"]);
const filters = [
  { key: "all", label: "전체" },
  { key: "pending", label: "검토 대기" },
  { key: "approved", label: "승인 완료" },
] as const;
type DeskRange = typeof filters[number]["key"];

function elderName(alias: string) {
  return alias.includes("어르신") ? alias : `${alias} 어르신`;
}
function channel(row: CallHistoryRow) {
  if (row.channel === "visit") return "대면 면담";
  return row.channel === "checkin" ? "글 안부 대화" : row.channel === "demo" ? "모의 통화" : "웹 안부 전화";
}
function statusText(row: CallHistoryRow) {
  if (row.state === "escalated") return callResultLabel(row.state);
  if (row.review_status === "pending") return "검토 대기";
  if (row.review_status === "draft") return "초안 저장";
  if (row.review_status === "approved") return "승인 완료";
  if (row.state === "in_progress") return "종료 미확인";
  if (row.state === "completed") return row.channel === "visit" ? "면담 완료" : row.channel === "checkin" ? "대화 완료" : "통화 완료";
  return callResultLabel(row.state);
}
function bookingHref(clientId: string) {
  return "#/call?" + new URLSearchParams({ view: "booking", client: clientId });
}
function recordHref(row: CallHistoryRow, selected: DeskRange) {
  if (selected === "all") return callsLink({ callId: row.call_id, sessionId: row.session_id });
  return recordsLink({ sessionId: row.session_id, filter: selected === "pending" ? "needs" : "approved" });
}

function CallTime({ iso }: { iso: string | null }) {
  if (!iso) return <>시각 미기록</>;
  const date = new Date(iso);
  return <time className="home-time" dateTime={iso}><span>{shortDate.format(date)}</span> <span>{clock.format(date)}</span></time>;
}

function BookingLink({ row }: { row: CallHistoryRow }) {
  return <a href={bookingHref(row.client_id)}><CallTime iso={row.occurred_at}/><strong>{elderName(row.alias)}</strong></a>;
}

export function CareHome() {
  const [rows, setRows] = useState<CallHistoryRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [range, setRange] = useState<DeskRange | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(list => {
      if (!controller.signal.aborted) setRows(list);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    const previous = document.title;
    document.title = "업무 홈 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);
  const ordered = [...(rows ?? [])].sort((a, b) => (b.occurred_at ? Date.parse(b.occurred_at) : 0) - (a.occurred_at ? Date.parse(a.occurred_at) : 0));
  const now = Date.now();
  const upcoming = ordered.filter(row => row.channel === "web" && upcomingStates.has(row.state) && row.occurred_at && Date.parse(row.occurred_at) > now).reverse();
  const scheduledKeys = new Set(upcoming.map(rowKey));
  const recent = ordered.filter(row => !scheduledKeys.has(rowKey(row)));
  const groups = { all: recent, pending: groupCalls(recent).needs, approved: recent.filter(row => row.review_status === "approved") };
  const selected = range ?? (groups.pending.length ? "pending" : "all");
  const displayed = groups[selected].slice(0, 12);

  return <main className="home">
    <header className="home-head">
      <div><h1>업무 홈</h1><p className="home-date">{longDate.format(now)}</p></div>
      <a className="btn primary" href="#/call"><Icon name="phone-in" size={16} />전화 받기</a>
    </header>
    <div className="home-work">
      <section className="home-schedule" aria-labelledby="home-schedule-title">
        <h2 id="home-schedule-title"><Icon name="calendar"/>전화 일정</h2>
        <div className="home-bookings">
          {upcoming.length > 0 ? <>
            <BookingLink row={upcoming[0]}/>
            {upcoming.length > 1 && <details><summary>외 {upcoming.length - 1}건</summary>
              <ul>{upcoming.slice(1).map(row => <li key={rowKey(row)}><BookingLink row={row}/></li>)}</ul>
            </details>}
          </> : <p>{rows ? "예약된 전화가 없습니다." : failed ? "일정을 불러오지 못했습니다." : "일정을 불러오는 중입니다."}</p>}
        </div>
        <a className="home-book-link" href="#/call?view=booking"><Icon name="plus"/>전화 예약</a>
      </section>
      <section className="home-history" aria-labelledby="home-recent-title">
        <header><h2 id="home-recent-title">최근 통화·면담</h2>
          {selected === "all"
            ? <a href={callsLink()}>통화 목록 <Icon name="arrow-right"/></a>
            : <a href={recordsLink({ filter: selected === "pending" ? "needs" : "approved" })}>면담 기록 <Icon name="arrow-right"/></a>}</header>
        <div className="home-filters" role="group" aria-label="면담 검토 상태">
          {filters.map(filter => <button type="button" key={filter.key} aria-pressed={selected === filter.key} aria-controls="home-recent" onClick={() => setRange(filter.key)}>
            {filter.label} <span>{rows ? groups[filter.key].length : "—"}</span>
          </button>)}
        </div>
        <div id="home-recent">
          {failed && <p className="home-empty" role="alert">통화 기록을 불러오지 못했습니다. <button type="button" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>다시 불러오기</button></p>}
          {!failed && rows === null && <p className="home-empty" role="status">통화를 불러오는 중입니다.</p>}
          {rows && !groups[selected].length && <p className="home-empty" role="status">{selected === "all" ? "아직 등록된 통화가 없습니다." : selected === "approved" ? "승인된 면담이 없습니다." : "검토할 면담이 없습니다."}</p>}
          {groups[selected].length > 0 && <table className="home-table" aria-label="최근 통화·면담">
            <thead><tr><th scope="col">대상자</th><th scope="col">일시</th><th scope="col" className="home-method">연락 방식</th><th scope="col">상태</th><th scope="col" aria-label="상세 보기"></th></tr></thead>
            <tbody>{displayed.map((row, index) => {
              const name = elderName(row.alias);
              const action = selected === "all" ? "연락 상세" : reviewAction(row);
              return <tr key={rowKey(row)} className={index >= 8 ? "home-earlier-row" : undefined}>
                <th scope="row"><strong>{name}</strong><small>{channel(row)}</small></th>
                <td><CallTime iso={row.occurred_at}/></td>
                <td className="home-method">{channel(row)}</td>
                <td><span className="home-status" data-review={needsReview(row) || undefined}>{statusText(row)}</span></td>
                <td><a className="home-row-link" href={recordHref(row, selected)} aria-label={`${name} ${row.occurred_at ? shortDate.format(new Date(row.occurred_at)) + " " + clock.format(new Date(row.occurred_at)) : ""} ${action}`}>
                  <span>{action}</span><Icon name="chevron-right"/></a></td>
              </tr>;
            })}</tbody>
          </table>}
        </div>
      </section>
      {displayed.length > 8 && <section className="home-earlier" aria-labelledby="home-earlier-title">
        <h2 id="home-earlier-title">{selected === "pending" ? "다음 검토 대기" : "이전 연락"}</h2>
        <ul>{displayed.slice(8).map(row => <li key={rowKey(row)}>
          <a href={recordHref(row, selected)}>
            <strong>{elderName(row.alias)}</strong><CallTime iso={row.occurred_at}/>
            <small>{channel(row)} · {statusText(row)}</small><Icon name="chevron-right"/>
          </a>
        </li>)}</ul>
      </section>}
    </div>
  </main>;
}
