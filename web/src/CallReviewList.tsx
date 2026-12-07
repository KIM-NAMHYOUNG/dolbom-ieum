import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiErrorMessage } from "./api";
import { callResultLabel, detailWhen, groupCalls, isRecord, listWhen, needsReview, rowKey, rowStatus } from "./callInbox";
import DeskReview from "./DeskReview";
import { listHash, openHash, rangeFromHash } from "./desk-links";
import type { DeskRange } from "./desk-links";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import { getInterviewReview, type InterviewReview } from "./session-review-api";
import "./call-review-list.css";

type Data = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; rows: CallHistoryRow[] };
const channelLabels = { web: "웹 안부 전화", demo: "모의 통화", checkin: "글 안부 대화", visit: "대면 면담" };
const upcomingStates = new Set(["scheduled", "queued", "ringing"]);
function elderName(alias: string) {
  return alias.includes("어르신") ? alias : `${alias} 어르신`;
}
function inRange(row: CallHistoryRow, range: DeskRange) {
  if (range === "pending") return needsReview(row);
  if (range === "approved") return row.review_status === "approved";
  return true;
}
function useMobile() {
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const sync = () => setMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return mobile;
}

export default function CallReviewList({ recordsOnly, clientId = null, sessionId = null, from = "calls" }: {
  recordsOnly: boolean; clientId?: string | null; sessionId?: string | null; from?: "calls" | "records";
}) {
  const [data, setData] = useState<Data>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [orphanKey, setOrphanKey] = useState<string | null>(null);
  const [review, setReview] = useState<InterviewReview | null>(null);
  const [reviewError, setReviewError] = useState<{id: string; message: string} | null>(null);
  const [reviewRetry, setReviewRetry] = useState(0);
  const mobile = useMobile();
  const kind = recordsOnly ? "records" : from;
  const range = rangeFromHash(window.location.hash);
  const title = recordsOnly ? "면담 기록" : "안부 통화";

  useEffect(() => {
    const controller = new AbortController();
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
  useEffect(() => { if (searching) searchInput.current?.focus(); }, [searching]);

  const allRows = data.kind === "ready" ? data.rows : [];
  const eligible = recordsOnly ? allRows.filter(isRecord) : allRows;
  const clients = new Map(eligible.map(row => [row.client_id, row.alias]));
  const needle = query.trim();
  const rows = eligible.filter(row => (!clientId || row.client_id === clientId) && (!needle ||
    [row.alias, row.occurred_at, channelLabels[row.channel], rowStatus(row).text, detailWhen(row.occurred_at)].join(" ").includes(needle)));
  const groups = groupCalls(rows.filter(row => inRange(row, range)));
  const visible = [...groups.needs, ...groups.earlier];
  const selected = sessionId ? eligible.find(row => row.session_id === sessionId)
    : orphanKey ? eligible.find(row => rowKey(row) === orphanKey) : mobile ? undefined : visible[0];
  const activeId = selected?.session_id ?? sessionId;
  const activeIdRef = useRef(activeId);
  useLayoutEffect(() => {
    activeIdRef.current = activeId;
    return () => { activeIdRef.current = null; };
  }, [activeId]);
  const snapshot = review && review.session_id === activeId ? review : null;
  const showDetail = Boolean(activeId || selected);
  const personId = selected?.client_id ?? snapshot?.client_id;
  const clientRows = personId ? allRows.filter(row => row.client_id === personId)
    .sort((a, b) => (b.occurred_at ?? "").localeCompare(a.occurred_at ?? "")) : [];
  const nextCall = clientRows.filter(row => upcomingStates.has(row.state) && row.occurred_at && Date.parse(row.occurred_at) >= Date.now() - 60_000).at(-1);
  const recent = clientRows.filter(row => !upcomingStates.has(row.state) && (!selected || rowKey(row) !== rowKey(selected))).slice(0, 4);

  useEffect(() => {
    if (!activeId) { setReview(null); setReviewError(null); return; }
    const controller = new AbortController();
    setReviewError(null);
    getInterviewReview(activeId, controller.signal).then(next => {
      if (!controller.signal.aborted) setReview(next);
    }).catch(error => {
      if (!controller.signal.aborted) setReviewError({ id: activeId, message: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [activeId, reviewRetry]);

  function goList(nextClient = clientId, nextRange = range) {
    setOrphanKey(null);
    window.location.hash = listHash(kind, nextClient, nextRange);
  }
  function choose(row: CallHistoryRow) {
    const nextKind = recordsOnly && !isRecord(row) ? "calls" : kind;
    const nextRange = inRange(row, range) ? range : "all";
    setOrphanKey(row.session_id ? null : rowKey(row));
    window.location.hash = row.session_id ? openHash(row.session_id, clientId, nextKind, nextRange) : listHash(nextKind, clientId, nextRange);
  }
  function saved(next: InterviewReview) {
    const onSavedRow = activeIdRef.current === next.session_id;
    if (onSavedRow) setReview(next);
    setData(current => current.kind === "ready" ? { kind: "ready", rows: current.rows.map(row => row.session_id === next.session_id
      ? { ...row, review_status: next.status === "approved" ? "approved" : "draft" } : row) } : current);
    if (onSavedRow && range === "pending" && next.status === "approved") window.location.hash = openHash(next.session_id, clientId, kind, "all");
    setRetry(value => value + 1);
  }
  const clientParam = personId ? `&${new URLSearchParams({client: personId})}` : "";
  const bookingHref = `#/call?view=booking${clientId ? "&" + new URLSearchParams({client:clientId}) : ""}`;
  const channel = selected ? channelLabels[selected.channel] : snapshot?.channel ? channelLabels[snapshot.channel] : "안부 면담";
  const now = new Date();
  function renderRow(row: CallHistoryRow) {
    const status = rowStatus(row);
    const on = selected && rowKey(row) === rowKey(selected);
    return <button type="button" key={rowKey(row)} className={"ci-row" + (status.dim ? " ci-dim" : "")} aria-pressed={Boolean(on)} onClick={() => choose(row)}>
      <strong>{elderName(row.alias)}</strong><time dateTime={row.occurred_at ?? undefined}>{listWhen(row.occurred_at, now)}</time>
      <span className="ci-outcome">{status.chips.map(chip => <span className={"ci-chip " + chip.tone} key={chip.tone}>{chip.label}</span>)}{status.text && <span>{status.text}</span>}</span>
    </button>;
  }
  return <main className={"care-inbox" + (mobile && showDetail ? " ci-detail-open" : "")}>
    <section className="ci-list" aria-label="통화 선택">
      <header className="ci-list-head"><h1>{title}</h1><a className="ci-icon ci-calendar" href={bookingHref} aria-label="안부 전화 예약" title="안부 전화 예약"><Icon name="calendar" size={17}/></a></header>
      <div className="ci-controls">
        <div className="ci-seg" role="group" aria-label="통화 필터">
          <button type="button" aria-pressed={range === "pending"} onClick={() => goList(clientId, "pending")}>검토 대기 <b>{rows.filter(needsReview).length}</b></button>
          <button type="button" aria-pressed={range === "all"} onClick={() => goList(clientId, "all")}>전체 <b>{rows.length}</b></button>
        </div>
        <div className="ci-filterbar"><label className="ci-client"><span>대상자</span><select value={clientId ?? ""} aria-label="대상자 필터" onChange={e => goList(e.target.value || null)}>
          <option value="">전체</option>{clientId && !clients.has(clientId) && <option value={clientId}>선택한 대상자</option>}
          {[...clients].sort((a,b) => a[1].localeCompare(b[1], "ko")).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </select><Icon name="chevron-down" size={13}/></label>
          <button type="button" className="ci-icon" aria-label={searching ? "검색 닫기" : "통화 검색"} title={searching ? "검색 닫기" : "통화 검색"} aria-expanded={searching}
            onClick={() => { setSearching(!searching); if (searching) setQuery(""); }}><Icon name={searching ? "close" : "search"} size={17}/></button>
        </div>
        {searching && <div className="ci-search"><input ref={searchInput} type="search" aria-label="이름 또는 통화일 검색" placeholder="이름 또는 통화일 검색" value={query}
          onChange={e => {setQuery(e.target.value); if(sessionId || orphanKey) goList();}}/>
          <label><input type="checkbox" checked={range === "approved"} onChange={e => goList(clientId,e.target.checked ? "approved" : "all")}/>승인 완료만</label></div>}
        {range === "approved" && !searching && <button type="button" className="ci-text-btn" onClick={() => goList(clientId,"all")}>승인 완료 필터 해제 ×</button>}
      </div>
      <div className="ci-scroll">
        {data.kind === "loading" && <p className="ci-notice" role="status">기록을 불러오고 있어요.</p>}
        {data.kind === "error" && <div className="ci-notice" role="alert">{data.message} <button type="button" onClick={() => setRetry(n => n+1)}>다시 불러오기</button></div>}
        {groups.needs.length > 0 && <section><h2>검토 필요</h2>{groups.needs.map(renderRow)}</section>}
        {groups.earlier.length > 0 && <section><h2>이전 통화</h2>{groups.earlier.map(renderRow)}</section>}
        {data.kind === "ready" && !visible.length && <p className="ci-notice">{needle ? "검색 결과가 없습니다." : range === "pending" ? "검토 대기 중인 통화가 없습니다." : "해당 통화가 없습니다."}</p>}
      </div>
    </section>
    <div className="ci-detail" key={activeId ?? (selected ? rowKey(selected) : "none")}>
      {mobile && showDetail && <button className="ci-back" type="button" onClick={() => goList()}><Icon name="arrow-left" size={16}/>{title} 목록</button>}
      {snapshot && <DeskReview key={snapshot.session_id} review={snapshot} listStatus={selected?.review_status ?? null} occurredAt={selected?.occurred_at ?? snapshot.started_at}
        result={callResultLabel(selected?.state ?? snapshot.session_state)} channelLabel={channel} onSaved={saved}/>}
      {activeId && !snapshot && (reviewError?.id === activeId ? <div className="ci-notice" role="alert">{reviewError.message} <button type="button" onClick={() => setReviewRetry(n=>n+1)}>다시 불러오기</button></div>
        : <p className="ci-notice" role="status">면담 기록을 불러오고 있습니다.</p>)}
      {!activeId && selected && <><header className="ci-topbar">{detailWhen(selected.occurred_at)} · {channel}</header><div className="ci-doc"><h2>{elderName(selected.alias)}</h2>
        <p className="ci-caption">{callResultLabel(selected.state)} · 이 통화에는 연결된 면담이 없습니다.</p></div></>}
      {!activeId && !selected && !mobile && <p className="ci-notice">목록에서 확인할 통화를 선택해 주세요.</p>}
      {personId && <details className="ci-contact"><summary>연락 정보</summary>
        <p>{nextCall?.occurred_at ? `다음 안부 전화 · ${detailWhen(nextCall.occurred_at)}` : "예정된 안부 전화가 없습니다."}</p>
        {recent.length > 0 && <ul aria-label="다른 통화">{recent.map(row=><li key={rowKey(row)}><button type="button" onClick={() => choose(row)}>{detailWhen(row.occurred_at)} · {channelLabels[row.channel]} · {callResultLabel(row.state)}</button></li>)}</ul>}
        <div><a href={`#/call?view=booking${clientParam}`}>이 대상자 전화 예약</a><a href={`#/call?${new URLSearchParams({client: personId})}`}>수신 미리보기</a></div>
      </details>}
    </div>
  </main>;
}
