import { useEffect, useState } from "react";
import { apiErrorMessage } from "./api";
import { isRecord, needsReview, rowKey } from "./callInbox";
import DeskReview from "./DeskReview";
import { listHash, openHash, rangeFromHash } from "./desk-links";
import type { DeskRange } from "./desk-links";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import { getInterviewReview } from "./session-review-api";
import type { InterviewReview } from "./session-review-api";
import "./desk.css";

type Data = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; rows: CallHistoryRow[] };

const channelLabels: Record<CallHistoryRow["channel"], string> = {
  web: "웹 안부 전화", demo: "모의 통화", checkin: "글 안부 대화",
};
const upcomingStates = new Set(["scheduled", "queued", "ringing"]);
const dayHeading = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short" });
const dayKeyFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });
const clockFormat = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const monthDay = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric" });
const weekdayFormat = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", weekday: "long" });

function useMatchMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [query]);
  return matches;
}

function dayKey(iso: string | null) {
  return iso ? dayKeyFormat.format(new Date(iso)) : "";
}
function clock(iso: string | null) {
  return iso ? clockFormat.format(new Date(iso)) : "";
}
function queueStatus(row: CallHistoryRow) {
  if (row.state === "no_answer" && !row.review_status) return { tone: "missed", text: "부재중" };
  if (row.review_status === "pending") return { tone: "pending", text: "검토 대기" };
  if (row.review_status === "draft") return { tone: "draft", text: "임시저장" };
  if (row.review_status === "approved") return { tone: "approved", text: "승인 완료" };
  if (row.state === "escalated") return { tone: "pending", text: "응급 종료" };
  if (row.state === "scheduled" || row.state === "queued") return { tone: "", text: "예정" };
  if (row.state === "ringing" || row.state === "in_progress") return { tone: "", text: "통화 중" };
  if (row.state === "cancelled") return { tone: "", text: "취소" };
  if (row.state === "no_answer") return { tone: "missed", text: "부재중" };
  return { tone: "", text: "통화 완료" };
}
function elderName(alias: string) {
  return alias.includes("어르신") ? alias : `${alias} 어르신`;
}
function inRange(row: CallHistoryRow, range: DeskRange) {
  if (range === "pending") return needsReview(row);
  if (range === "approved") return row.review_status === "approved";
  return true;
}
function byNewest(a: CallHistoryRow, b: CallHistoryRow) {
  return (b.occurred_at ?? "").localeCompare(a.occurred_at ?? "") || rowKey(b).localeCompare(rowKey(a));
}

function Status({ row }: { row: CallHistoryRow }) {
  const status = queueStatus(row);
  return <span className={"md-state" + (status.tone ? " md-state-" + status.tone : "")}><i aria-hidden="true" />{status.text}</span>;
}

export default function CallReviewList({
  recordsOnly, clientId = null, sessionId = null, from = "calls",
}: {
  recordsOnly: boolean;
  clientId?: string | null;
  sessionId?: string | null;
  from?: "calls" | "records";
}) {
  const [data, setData] = useState<Data>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [orphanKey, setOrphanKey] = useState<string | null>(null);
  const [review, setReview] = useState<InterviewReview | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewRetry, setReviewRetry] = useState(0);
  const mobile = useMatchMedia("(max-width: 760px)");
  const kind = recordsOnly ? "records" : from;
  const range = rangeFromHash(window.location.hash);
  const title = recordsOnly ? "면담 기록" : "안부 데스크";

  useEffect(() => {
    const controller = new AbortController();
    setData(current => current.kind === "ready" ? current : { kind: "loading" });
    getCallHistory(controller.signal).then(rows => {
      if (!controller.signal.aborted) setData({ kind: "ready", rows });
    }).catch(error => {
      if (!controller.signal.aborted) setData({ kind: "error", message: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · 돌봄이음`;
    return () => { document.title = previous; };
  }, [title]);

  const rows = data.kind === "ready"
    ? data.rows.filter(row => (!recordsOnly || isRecord(row)) && (!clientId || row.client_id === clientId))
    : [];
  const needle = query.trim();
  const visible = rows.filter(row => inRange(row, range) && (!needle || [row.alias, row.occurred_at ?? "", channelLabels[row.channel], queueStatus(row).text].join(" ").includes(needle)))
    .sort(byNewest);
  const dates = [...new Set(visible.map(row => dayKey(row.occurred_at)))];
  const selected = sessionId
    ? rows.find(row => row.session_id === sessionId) ?? visible.find(row => row.session_id === sessionId) ?? null
    : orphanKey
      ? rows.find(row => rowKey(row) === orphanKey) ?? null
      : mobile ? null : visible[0] ?? null;
  const activeId = selected?.session_id ?? sessionId;
  const showDetail = Boolean(activeId || orphanKey);
  const personId = selected?.client_id ?? (review?.session_id === activeId ? review.client_id : null);
  const clientRows = personId ? rows.filter(row => row.client_id === personId).sort(byNewest) : [];
  const nextCall = clientRows.filter(row => upcomingStates.has(row.state) && row.occurred_at && Date.parse(row.occurred_at) >= Date.now() - 60_000)
    .sort((a, b) => (a.occurred_at ?? "").localeCompare(b.occurred_at ?? ""))[0] ?? null;
  const recent = clientRows.filter(row => row !== nextCall).slice(0, 4);

  useEffect(() => {
    if (!activeId) { setReview(null); setReviewError(null); return; }
    const controller = new AbortController();
    setReview(current => current?.session_id === activeId ? current : null);
    setReviewError(null);
    getInterviewReview(activeId, controller.signal).then(snapshot => {
      if (!controller.signal.aborted) setReview(snapshot);
    }).catch(error => {
      if (!controller.signal.aborted) setReviewError(apiErrorMessage(error));
    });
    return () => controller.abort();
  }, [activeId, reviewRetry]);

  useEffect(() => {
    document.body.classList.toggle("shell-detail", mobile && showDetail);
    return () => document.body.classList.remove("shell-detail");
  }, [mobile, showDetail]);

  function goList() {
    setOrphanKey(null);
    window.location.hash = listHash(kind, clientId, rangeFromHash(window.location.hash));
  }
  function choose(row: CallHistoryRow) {
    if (!row.session_id) {
      setOrphanKey(rowKey(row));
      if (window.location.hash.startsWith("#/review")) {
        window.location.hash = listHash(kind, clientId, rangeFromHash(window.location.hash));
      }
      return;
    }
    setOrphanKey(null);
    const next = openHash(row.session_id, clientId, kind, rangeFromHash(window.location.hash));
    if (window.location.hash !== next) window.location.hash = next;
  }
  function applyRange(nextRange: DeskRange) {
    const currentRange = rangeFromHash(window.location.hash);
    if (currentRange === nextRange) return;
    const pool = rows.filter(row => inRange(row, nextRange));
    const still = sessionId ? pool.find(row => row.session_id === sessionId) : null;
    const first = pool.find(row => row.session_id);
    if (!mobile && (still?.session_id || first?.session_id)) {
      window.location.hash = openHash((still ?? first)!.session_id!, clientId, kind, nextRange);
      return;
    }
    setOrphanKey(null);
    window.location.hash = listHash(kind, clientId, nextRange);
  }
  function saved(snapshot: InterviewReview) {
    setReview(snapshot);
    setData(current => current.kind === "ready" ? {
      kind: "ready",
      rows: current.rows.map(row => row.session_id === snapshot.session_id
        ? { ...row, review_status: snapshot.status === "approved" ? "approved" : "draft" }
        : row),
    } : current);
    setRetry(value => value + 1);
  }

  const previewClient = selected?.client_id ?? review?.client_id ?? null;
  const previewHref = previewClient ? `#/call?${new URLSearchParams({ client: previewClient })}` : "#/call";
  const bookingHref = previewClient
    ? `#/call?${new URLSearchParams({ view: "booking", client: previewClient })}`
    : "#/call?view=booking";
  const channel = selected ? channelLabels[selected.channel] : review?.channel === "web" ? "웹 안부 전화" : review?.channel === "demo" ? "모의 통화" : "안부 면담";

  return <main className={"md-main" + (showDetail ? " md-detail-open" : "")}>
    <div className="md-mast">
      <div>
        <div className="md-breadcrumb"><span>담당자 업무</span><Icon name="chevron-right" size={12} /><span>{recordsOnly ? "면담 기록" : "통화·면담"}</span></div>
        <h1>{title}</h1>
      </div>
      <a className="md-ring-trigger" href={previewHref}><Icon name="phone-in" size={17} /><span>수신 미리보기</span></a>
    </div>
    <div className="md-desk-frame">
      <section className="md-queue" aria-label="통화 선택">
        <header className="md-queue-head">
          <div className="md-block-title"><Icon name="inbox" size={18} /><h2>통화 목록</h2><span className="md-tally">{rows.length}</span></div>
          <label className="md-search"><Icon name="search" size={16} />
            <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="이름 또는 통화일 검색" aria-label="통화 검색" />
          </label>
          <div className="md-queue-tabs" role="group" aria-label="통화 필터">
            {([["all", "전체"], ["pending", "검토 대기"], ["approved", "승인"]] as const).map(([key, label]) =>
              <button key={key} type="button" aria-pressed={range === key} onClick={() => applyRange(key)}>{label}</button>)}
          </div>
          {clientId && <p className="md-filter-note"><a href={listHash(kind, null, range)}>전체 대상자 보기</a></p>}
        </header>
        <div className="md-queue-body">
          {data.kind === "loading" && <p className="md-empty-queue" role="status">기록을 불러오고 있어요.</p>}
          {data.kind === "error" && <div className="md-empty-queue" role="alert"><p>{data.message}</p><button type="button" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>}
          {data.kind === "ready" && dates.map(date => <div className="md-date-group" key={date || "undated"}>
            <h3>{date ? dayHeading.format(new Date(date + "T12:00:00+09:00")) : "시각 미기록"}</h3>
            {visible.filter(row => dayKey(row.occurred_at) === date).map(row => {
              const on = selected ? rowKey(row) === rowKey(selected) : row.session_id === sessionId;
              return <button key={rowKey(row)} type="button" className="md-call-row" aria-pressed={on} onClick={() => choose(row)}>
                <span className="md-row-top"><strong>{row.alias.includes("어르신") ? row.alias : <>{row.alias} <small>어르신</small></>}</strong><time>{clock(row.occurred_at)}</time></span>
                <span className="md-row-bottom"><span>{channelLabels[row.channel]}</span><Status row={row} /></span>
              </button>;
            })}
          </div>)}
          {data.kind === "ready" && visible.length === 0 && <div className="md-empty-queue">
            <Icon name="search" />
            <p>{needle ? "일치하는 통화가 없습니다." : range === "pending" ? "검토 대기 중인 통화가 없습니다." : range === "approved" ? "승인한 통화가 없습니다." : recordsOnly ? "아직 종료된 면담 기록이 없습니다." : "아직 통화 기록이 없습니다."}</p>
            {(needle || range !== "all") && <button type="button" onClick={() => { setQuery(""); applyRange("all"); }}>전체 통화 보기</button>}
          </div>}
        </div>
      </section>
      <div className="md-paper-column">
        {activeId && review?.session_id === activeId && <DeskReview review={review}
          listStatus={selected?.review_status ?? (review.status === "approved" ? "approved" : null)}
          channelLabel={channel} onBack={goList} onSaved={saved} />}
        {activeId && !review && !reviewError && <p className="md-column-note" role="status">면담 기록을 불러오고 있습니다.</p>}
        {activeId && reviewError && <div className="md-column-note" role="alert"><p>{reviewError}</p><button type="button" onClick={() => setReviewRetry(value => value + 1)}>다시 불러오기</button></div>}
        {!activeId && selected && <div className="md-column-note"><button className="md-review-back" type="button" onClick={goList}><Icon name="arrow-left" size={16} />통화 목록</button><p>이 통화에는 연결된 면담이 없습니다.</p></div>}
        {!activeId && !selected && !mobile && <p className="md-column-note">왼쪽 목록에서 통화를 선택해 주세요.</p>}
      </div>
      {(selected || review) && <aside className="md-notebook" aria-label={(selected?.alias ?? review?.alias ?? "어르신") + "의 연락 수첩"}>
        <header className="md-notebook-title"><Icon name="book" size={19} /><h2>연락 수첩</h2></header>
        <div className="md-profile">
          <span className="md-monogram" aria-hidden="true">{(selected?.alias ?? review?.alias ?? "어").trim().slice(0, 1)}</span>
          <div><strong>{elderName(selected?.alias ?? review?.alias ?? "어르신")}</strong><span>통화 {clientRows.length}건 기록</span></div>
        </div>
        <section className="md-rail-section">
          <h3><Icon name="history" size={16} />최근 연락</h3>
          {recent.length === 0 && <p>기록된 연락이 없습니다.</p>}
          <ol className="md-chronology">{recent.map(row => <li key={rowKey(row)} data-active={selected ? rowKey(row) === rowKey(selected) : undefined}>
            <button type="button" onClick={() => choose(row)} aria-current={selected && rowKey(row) === rowKey(selected) ? "true" : undefined}>
              <time>{row.occurred_at ? `${monthDay.format(new Date(row.occurred_at))} · ${clock(row.occurred_at)}` : "시각 미기록"}</time>
              <span>{channelLabels[row.channel]}</span>
              <Status row={row} />
            </button>
          </li>)}</ol>
        </section>
        <section className="md-rail-section md-next">
          <h3><Icon name="calendar" size={16} />다음 안부 전화</h3>
          {nextCall?.occurred_at ? <div className="md-next-date">
            <span className="md-date-leaf">
              <small>{Number(dayKey(nextCall.occurred_at).slice(5, 7))}월</small>
              <b>{Number(dayKey(nextCall.occurred_at).slice(8, 10))}</b>
            </span>
            <div><strong>{weekdayFormat.format(new Date(nextCall.occurred_at))} {clock(nextCall.occurred_at)}</strong><p>{channelLabels[nextCall.channel]}</p></div>
          </div> : <p>예정된 전화가 없습니다.</p>}
          <a className="md-rail-action" href={bookingHref}>{nextCall ? "예약 일정 보기" : "전화 예약하기"}<Icon name="arrow-up-right" size={14} /></a>
        </section>
      </aside>}
    </div>
  </main>;
}
