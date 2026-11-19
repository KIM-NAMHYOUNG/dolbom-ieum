import { useEffect, useState } from "react";
import { apiErrorMessage } from "./api";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import { historyLink, reviewLink } from "./route";
import "./call-review-list.css";

type Data = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; rows: CallHistoryRow[] };
const channelLabels = { web: "웹 안부 전화", demo: "모의 통화", checkin: "안부 대화" };
const stateLabels = {
  scheduled: "예정", queued: "연결 대기", ringing: "수신 중", in_progress: "진행 중",
  completed: "완료", escalated: "응급 안내 후 종료", no_answer: "무응답", cancelled: "취소",
};
const reviewLabels = { pending: "검토 대기", draft: "초안 저장", approved: "승인 완료" };
const day = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeZone: "Asia/Seoul" });
const clock = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Seoul" });

function isRecord(row: CallHistoryRow) {
  return !!row.session_id && (row.state === "completed" || row.state === "escalated" || row.state === "no_answer");
}

export default function CallReviewList({ recordsOnly, clientId = null, pendingOnly = false }: {
  recordsOnly: boolean; clientId?: string | null; pendingOnly?: boolean;
}) {
  const [data, setData] = useState<Data>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData({ kind: "loading" });
    getCallHistory(controller.signal).then(rows => {
      if (!controller.signal.aborted) setData({ kind: "ready", rows });
    }).catch(error => {
      if (!controller.signal.aborted) setData({ kind: "error", message: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [retry, recordsOnly]);

  const title = recordsOnly ? "면담 기록" : "통화 목록";
  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · 돌봄이음`;
    return () => { document.title = previous; };
  }, [title]);
  const kind = recordsOnly ? "records" : "calls";
  const base = historyLink(kind);
  const rows = data.kind === "ready" ? data.rows.filter(row => !recordsOnly || isRecord(row)) : [];
  const clients = new Map(rows.map(row => [row.client_id, row.alias]));
  const filtered = rows.filter(row => (!clientId || row.client_id === clientId) &&
    (!pendingOnly || row.review_status === "pending" || row.review_status === "draft"));
  const booking = new URLSearchParams({ view: "booking" });
  if (clientId) booking.set("client", clientId);

  return <main className="call-review-list">
    <div className="crl-title">
      <h1>{title}</h1>
      {!recordsOnly && <a className="crl-book" href={`#/call?${booking}`}>안부 전화 예약</a>}
    </div>
    {data.kind === "loading" && <p role="status">기록을 불러오고 있어요…</p>}
    {data.kind === "error" && <div className="crl-message"><p role="alert">{data.message}</p>
      <button type="button" onClick={() => setRetry(v => v + 1)}>다시 불러오기</button></div>}
    {data.kind === "ready" && <>
      <div className="crl-filters">
        <label className="crl-client">대상자
          <select value={clientId ?? ""} onChange={event => {
            window.location.hash = historyLink(kind, event.target.value, pendingOnly);
          }}>
            <option value="">전체 대상자</option>
            {clientId && !clients.has(clientId) && <option value={clientId}>{data.rows.find(row => row.client_id === clientId)?.alias ?? "선택한 대상자"}</option>}
            {[...clients].sort((a, b) => a[1].localeCompare(b[1], "ko")).map(([id, alias]) => <option value={id} key={id}>{alias}</option>)}
          </select>
        </label>
        <label className="crl-pending"><input type="checkbox" checked={pendingOnly} onChange={event => {
          window.location.hash = historyLink(kind, clientId, event.target.checked);
        }}/>검토 대기만 보기</label>
      </div>
      <table className="crl-table" aria-label={title}>
        <thead><tr><th scope="col">일시</th><th scope="col">대상자</th><th scope="col">통화 상태</th><th scope="col">검토 상태</th><th scope="col"><span className="crl-sr">기록 열기</span></th></tr></thead>
        <tbody>{filtered.map(row => <tr key={row.call_id ? `call-${row.call_id}` : `session-${row.session_id}`}>
          <td className="crl-date">{row.occurred_at ? <time dateTime={row.occurred_at}>{day.format(new Date(row.occurred_at))}<small>{clock.format(new Date(row.occurred_at))}</small></time> : "시각 미기록"}</td>
          <th scope="row" className="crl-person">{row.alias}<small>{channelLabels[row.channel]}</small></th>
          <td className="crl-state"><span className="crl-mobile">통화 </span>{stateLabels[row.state]}</td>
          <td className="crl-status">{row.review_status ? reviewLabels[row.review_status] : "—"}</td>
          <td className="crl-action">{row.session_id
            ? <a href={reviewLink(row.session_id, clientId, kind, pendingOnly)} aria-label={`${row.alias} ${row.occurred_at ? day.format(new Date(row.occurred_at)) + " " + clock.format(new Date(row.occurred_at)) + " " : ""}면담 기록 열기`}>
              {row.review_status === "pending" || row.review_status === "draft" ? "검토하기" : "기록 보기"} <span aria-hidden="true">›</span></a>
            : <span>{row.state === "queued" || row.state === "ringing" ? "연결 전" : "면담 없음"}</span>}</td>
        </tr>)}</tbody>
      </table>
      {filtered.length === 0 && <div className="crl-empty">
        <p>{pendingOnly ? "검토 대기 중인 기록이 없어요." : recordsOnly ? "아직 종료된 면담 기록이 없어요." : "아직 통화 기록이 없어요."}</p>
        {pendingOnly ? <a href={historyLink(kind, clientId)}>전체 상태 보기</a>
          : clientId ? <a href={base}>전체 대상자 보기</a>
          : recordsOnly ? <a href="#/calls">통화 목록 보기</a> : <a href="#/call?view=booking">첫 안부 전화 예약</a>}
      </div>}
    </>}
  </main>;
}
