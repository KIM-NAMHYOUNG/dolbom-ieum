import { useEffect, useState } from "react";
import { needsReview } from "./callInbox";
import { openHash } from "./desk-links";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";

const clock = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const shortDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
const upcomingStates = new Set(["scheduled", "queued", "ringing"]);
const pastels = ["#E8F3FF", "#E8F8F0", "#FFF4E0", "#F3EEFF", "#FFE8EE", "#E7F6F4"];

function pastel(name: string) {
  return pastels[[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % pastels.length];
}
function channel(row: CallHistoryRow) {
  return row.channel === "checkin" ? "글 안부 대화" : row.channel === "demo" ? "모의 통화" : "웹 안부 전화";
}
function statusText(row: CallHistoryRow) {
  if (row.review_status === "pending") return "검토 대기";
  if (row.review_status === "draft") return "임시저장";
  if (row.review_status === "approved") return "승인 완료";
  if (row.state === "no_answer") return "부재중";
  if (upcomingStates.has(row.state)) return "예정";
  return "통화 완료";
}
function tone(row: CallHistoryRow) {
  if (row.review_status === "pending") return "wait";
  if (row.review_status === "draft") return "draft";
  if (row.review_status === "approved") return "ok";
  if (row.state === "no_answer") return "miss";
  return "text";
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
  const ordered = [...(rows ?? [])].sort((a, b) => (b.occurred_at ?? "").localeCompare(a.occurred_at ?? ""));
  const toReview = ordered.filter(needsReview);
  const approved = ordered.filter(row => row.review_status === "approved").length;
  const upcoming = ordered.filter(row => upcomingStates.has(row.state) && row.occurred_at && Date.parse(row.occurred_at) > Date.now())
    .sort((a, b) => (a.occurred_at ?? "").localeCompare(b.occurred_at ?? ""));
  const queue = showAll || !toReview.length ? ordered : toReview;
  const tiles = [
    { label: "검토 대기", value: rows ? toReview.length : "—", href: "#/calls?pending=1", icon: "inbox", tone: "wait" },
    { label: "승인 완료", value: rows ? approved : "—", href: "#/calls?range=approved", icon: "check", tone: "ok" },
    { label: "예정된 전화", value: rows ? upcoming.length : "—", href: "#/call?view=booking", icon: "calendar", tone: "info" },
    { label: "전체 기록", value: rows ? ordered.length : "—", href: "#/calls", icon: "file", tone: "info" },
  ];

  return <main className="home">
    <header className="home-head">
      <div><p>오늘의 돌봄 업무</p><h1>업무 홈</h1></div>
      <a className="btn primary" href="#/call?view=booking"><Icon name="calendar" size={16} />전화 예약</a>
    </header>
    <section className="kpis" aria-label="오늘 요약">
      {tiles.map(tile => <a key={tile.label} href={tile.href}>
        <span className={"kpi-icon is-" + tile.tone}><Icon name={tile.icon} size={18} /></span>
        <b>{tile.value}</b>
        <span>{tile.label}</span>
      </a>)}
    </section>
    <div className="home-grid">
      <section className="panel">
        <header>
          <h2>최근 통화·면담</h2>
          <a href={toReview.length ? "#/calls?pending=1" : "#/calls"}>전체 보기</a>
        </header>
        <div className="seg" role="group" aria-label="업무 범위">
          <button type="button" aria-pressed={!showAll && toReview.length > 0} disabled={!toReview.length} onClick={() => setShowAll(false)}>검토할 면담 <b>{toReview.length}</b></button>
          <button type="button" aria-pressed={showAll || !toReview.length} onClick={() => setShowAll(true)}>전체 연락 <b>{ordered.length}</b></button>
        </div>
        {rows === null && <p className="muted" role="status">통화를 불러오고 있어요.</p>}
        {rows && queue.length === 0 && <p className="muted">아직 등록된 통화가 없습니다.</p>}
        {queue.length > 0 && <table className="rows">
          <thead><tr><th>대상자</th><th>시각</th><th>채널</th><th>상태</th></tr></thead>
          <tbody>
            {queue.slice(0, 8).map(row => <tr key={(row.call_id ?? row.session_id) + "-home"}>
              <td><a href={row.session_id ? openHash(row.session_id, null, "calls", needsReview(row) ? "pending" : "all") : "#/calls"}>
                <i style={{ background: pastel(row.alias) }} aria-hidden="true">{row.alias.trim().slice(0, 1)}</i>
                <span><b>{row.alias.includes("어르신") ? row.alias : `${row.alias} 어르신`}</b><small>{channel(row)}</small></span>
              </a></td>
              <td className="num">{row.occurred_at ? `${shortDate.format(new Date(row.occurred_at))} ${clock.format(new Date(row.occurred_at))}` : "—"}</td>
              <td>{channel(row)}</td>
              <td><span className={"badge is-" + tone(row)}>{statusText(row)}</span></td>
            </tr>)}
          </tbody>
        </table>}
      </section>
      <div className="home-side">
        <section className="panel">
          <header><h2>예정된 전화</h2><a href="#/call?view=booking">예약</a></header>
          {rows && upcoming.length === 0 && <p className="muted">예정된 전화가 없습니다.</p>}
          {upcoming.length > 0 && <ul className="agenda">{upcoming.slice(0, 4).map(row => <li key={(row.call_id ?? row.session_id) + "-up"}>
            <a href="#/call?view=booking">
              <b>{row.alias.includes("어르신") ? row.alias : `${row.alias} 어르신`}</b>
              <span>{row.occurred_at ? `${shortDate.format(new Date(row.occurred_at))} ${clock.format(new Date(row.occurred_at))}` : "시각 미기록"}</span>
            </a>
          </li>)}</ul>}
        </section>
        <section className="panel">
          <header><h2>빠른 작업</h2></header>
          <ul className="quick">
            <li><a href="#/call">전화 받기<small>지금 안부를 받아요</small></a></li>
            <li><a href="#/voice">음성 시험<small>마이크를 확인해요</small></a></li>
            <li><a href="#/checkin">글 안부<small>글로 안부를 나눠요</small></a></li>
          </ul>
        </section>
      </div>
    </div>
  </main>;
}
