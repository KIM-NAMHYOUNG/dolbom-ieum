import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarPlus, FileText, Link2, Phone, User, Users } from "lucide-react";
import { apiErrorMessage } from "./api";
import type { Turn } from "./api";
import {
  callResultLabel, checklistCaption, detailWhen, elapsedLabel, evidenceMark, groupCalls,
  isRecord, listWhen, needsReview, reviewAction, reviewCell, rowKey, rowStatus, utteranceStamp,
} from "./callInbox";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import { historyLink, reviewLink } from "./route";
import { getInterviewReview } from "./session-review-api";
import type { InterviewReview, InterviewReviewRow } from "./session-review-api";
import "./call-review-list.css";

type Data = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; rows: CallHistoryRow[] };

const channelLabels: Record<CallHistoryRow["channel"], string> = {
  web: "웹 안부 전화", demo: "모의 통화", checkin: "안부 대화",
};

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

function StatusLine({ row }: { row: CallHistoryRow }) {
  const status = rowStatus(row);
  return <span className="inbox-status">
    {status.chips.map(chip => <span className={`inbox-chip-label is-${chip.tone}`} key={chip.tone}>{chip.label}</span>)}
    {status.text && <span>{status.text}</span>}
  </span>;
}

function ReviewValue({ status }: { status: CallHistoryRow["review_status"] }) {
  const cell = reviewCell(status);
  return cell.tone === "text" ? <>{cell.text}</> : <span className={`inbox-chip-label is-${cell.tone}`}>{cell.text}</span>;
}

function Utterance({ turn, review, alias }: { turn: Turn; review: InterviewReview; alias: string }) {
  const who = turn.speaker === "ai" ? "돌봄이음" : alias;
  return <p>
    <span className="inbox-num">{utteranceStamp(turn.at, review.started_at, turn.index)} · {who}</span>
    {turn.text}
  </p>;
}

function Preview({
  row,   review, reviewState, errorMessage, onRetry, layout, listTitle, clientId, kind, pendingOnly, onBack,
}: {
  row: CallHistoryRow;
  review: InterviewReview | null;
  reviewState: "idle" | "loading" | "error";
  errorMessage: string | null;
  onRetry: () => void;
  layout: "desktop" | "mobile";
  listTitle: string;
  clientId: string | null;
  kind: "calls" | "records";
  pendingOnly: boolean;
  onBack: () => void;
}) {
  const [itemId, setItemId] = useState<string | null>(null);
  useEffect(() => {
    if (!review) { setItemId(null); return; }
    setItemId(current => current && review.rows.some(item => item.id === current)
      ? current
      : review.rows.find(item => item.answer)?.id ?? review.rows[0]?.id ?? null);
  }, [review]);
  const action = reviewAction(row);
  const href = row.session_id ? reviewLink(row.session_id, clientId, kind, pendingOnly) : null;
  const when = row.occurred_at
    ? `${detailWhen(row.occurred_at)} · ${channelLabels[row.channel]}`
    : `시각 미기록 · ${channelLabels[row.channel]}`;
  const missing = review ? review.rows.filter(item => item.answer == null).length : 0;
  const active = review?.rows.find(item => item.id === itemId) ?? null;
  const go = action && href ? <a className="inbox-go" href={href}>{action} <ArrowRight size={16} strokeWidth={2} aria-hidden="true" /></a> : null;

  return <section className="inbox-preview" aria-label="통화 미리보기">
    {layout === "mobile" ? <div className="inbox-back">
      <button type="button" onClick={onBack} aria-label="통화 목록으로"><ArrowLeft size={22} strokeWidth={1.75} aria-hidden="true" /></button>
      <span>{listTitle}</span>
    </div> : <div className="inbox-preview-bar">
      <span className="inbox-num">{when}</span>
      {go}
    </div>}
    <div className="inbox-preview-body">
      <h2>{row.alias}</h2>
      {layout === "mobile" && <p className="inbox-meta inbox-num">{when}</p>}
      {review && <p className="inbox-meta">{checklistCaption(review.rows.length, missing)}</p>}
      {reviewState === "loading" && <p className="inbox-meta" role="status">면담 내용을 확인하고 있어요.</p>}
      {reviewState === "error" && <p className="inbox-alert" role="alert">{errorMessage ?? "면담 내용을 불러오지 못했어요."} <button type="button" onClick={onRetry}>다시 불러오기</button></p>}
      {!row.session_id && <p className="inbox-meta">이 통화에는 연결된 면담이 없어요.</p>}
      <dl className="inbox-facts">
        <div><dt>통화 결과</dt><dd>{callResultLabel(row.state)}</dd></div>
        <div><dt>면담 기록</dt><dd><ReviewValue status={row.review_status} /></dd></div>
        <div><dt>통화 후</dt><dd className="inbox-num">{elapsedLabel(row.occurred_at, new Date())}</dd></div>
      </dl>
      {review && review.rows.length > 0 && <>
        <h3>체크리스트 {layout === "desktop" && <small>원문 기준 미리보기</small>}</h3>
        <ul className="inbox-check">
          {review.rows.map(item => {
            const mark = evidenceMark(item);
            const on = item.id === active?.id;
            return <li key={item.id}>
              <button type="button" className={"inbox-check-row" + (on ? " is-on" : "")} aria-pressed={on} onClick={() => setItemId(item.id)}>
                <b>{item.label}</b>
                <span className="inbox-check-value">{item.summary}</span>
                <span className={"inbox-check-count" + (mark.missing ? " is-miss" : "")}>{mark.text}</span>
              </button>
            </li>;
          })}
        </ul>
        {layout === "desktop" && active && <Evidence item={active} review={review} alias={row.alias} />}
      </>}
      {review && review.rows.length === 0 && <p className="inbox-meta">{checklistCaption(0, 0)}</p>}
    </div>
    {layout === "mobile" && <div className="inbox-foot">{go ?? <p>면담 기록이 없어요.</p>}</div>}
  </section>;
}

function Evidence({ item, review, alias }: { item: InterviewReviewRow; review: InterviewReview; alias: string }) {
  const turns = [item.question, item.answer].filter((turn): turn is Turn => turn != null);
  return <div className="inbox-evidence">
    <h3>{item.label} <small>근거 발화</small></h3>
    {turns.length > 0 ? <div className="inbox-utter">
      {turns.map(turn => <Utterance turn={turn} review={review} alias={alias} key={turn.index} />)}
    </div> : <p className="inbox-miss">이 항목에 연결된 근거 발화가 없어요.</p>}
  </div>;
}

export default function CallReviewList({ recordsOnly, clientId = null, pendingOnly = false }: {
  recordsOnly: boolean; clientId?: string | null; pendingOnly?: boolean;
}) {
  const [data, setData] = useState<Data>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [reviewTick, setReviewTick] = useState(0);
  const [reviewRetry, setReviewRetry] = useState(0);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<{ id: string; message: string } | null>(null);
  const reviews = useRef(new Map<string, InterviewReview>());
  const pushed = useRef(false);
  const mobile = useMatchMedia("(max-width: 700px)");
  const title = recordsOnly ? "면담 기록" : "안부 통화";
  const kind = recordsOnly ? "records" : "calls";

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

  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · 돌봄이음`;
    return () => { document.title = previous; };
  }, [title]);

  useEffect(() => {
    const onPop = () => { pushed.current = false; setDetailOpen(false); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const rows = data.kind === "ready" ? data.rows.filter(row => !recordsOnly || isRecord(row)) : [];
  const clients = new Map(rows.map(row => [row.client_id, row.alias]));
  const byClient = rows.filter(row => !clientId || row.client_id === clientId);
  const waitingCount = byClient.filter(needsReview).length;
  const visible = pendingOnly ? byClient.filter(needsReview) : byClient;
  const groups = groupCalls(visible);
  const flat = [...groups.needs, ...groups.earlier];
  const selected = flat.find(row => rowKey(row) === selectedKey) ?? flat[0] ?? null;
  const selectedId = selected?.session_id ?? null;
  const review = selectedId ? reviews.current.get(selectedId) ?? null : null;
  void reviewTick;

  useEffect(() => {
    if (!selectedId || reviews.current.has(selectedId)) { setLoadingId(null); return; }
    const controller = new AbortController();
    setLoadingId(selectedId);
    setReviewError(null);
    getInterviewReview(selectedId, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return;
      reviews.current.set(selectedId, snapshot);
      setLoadingId(current => current === selectedId ? null : current);
      setReviewTick(value => value + 1);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setReviewError({ id: selectedId, message: apiErrorMessage(error) });
      setLoadingId(current => current === selectedId ? null : current);
    });
    return () => controller.abort();
  }, [selectedId, reviewRetry]);

  function choose(row: CallHistoryRow) {
    setSelectedKey(rowKey(row));
    if (!window.matchMedia("(max-width: 700px)").matches) return;
    setDetailOpen(true);
    if (!pushed.current) {
      window.history.pushState({ callInboxDetail: true }, "");
      pushed.current = true;
    }
  }
  function closeDetail() {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    }
    setDetailOpen(false);
  }
  function showPending(next: boolean) {
    if (next !== pendingOnly) window.location.hash = historyLink(kind, clientId, next);
  }

  const booking = new URLSearchParams({ view: "booking" });
  if (clientId) booking.set("client", clientId);
  const now = new Date();
  const showMobileDetail = mobile && detailOpen && selected != null;
  const nav = [
    { label: "통화", href: historyLink("calls", clientId), current: !recordsOnly, Icon: Phone },
    { label: "대상자", href: "#/staff?view=clients", current: false, Icon: Users },
    { label: "기록", href: historyLink("records", clientId), current: recordsOnly, Icon: FileText },
  ];

  function renderRow(row: CallHistoryRow) {
    const key = rowKey(row);
    const on = selected != null && key === rowKey(selected);
    const status = rowStatus(row);
    return <button type="button" className={"inbox-item" + (on ? " is-on" : "") + (status.dim ? " is-off" : "")}
      key={key} aria-pressed={on} onClick={() => choose(row)}>
      <span className="inbox-name">{row.alias}</span>
      <time className="inbox-when inbox-num" dateTime={row.occurred_at ?? undefined}>{listWhen(row.occurred_at, now)}</time>
      <StatusLine row={row} />
    </button>;
  }

  const preview = selected ? <Preview
    key={rowKey(selected)}
    row={selected}
    review={review}
    reviewState={!selected.session_id ? "idle" : loadingId === selected.session_id ? "loading" : reviewError?.id === selected.session_id ? "error" : review ? "idle" : "loading"}
    errorMessage={reviewError?.id === selected.session_id ? reviewError.message : null}
    onRetry={() => { if (selected.session_id) { reviews.current.delete(selected.session_id); setReviewRetry(value => value + 1); } }}
    layout={showMobileDetail ? "mobile" : "desktop"}
    listTitle={title}
    clientId={clientId}
    kind={kind}
    pendingOnly={pendingOnly}
    onBack={closeDetail}
  /> : null;

  return <div className={"inbox" + (showMobileDetail ? " is-detail" : "")}>
    <nav className="inbox-rail" aria-label="담당자 메뉴">
      <a className="inbox-mark" href="#/" aria-label="돌봄이음 홈"><Link2 size={18} strokeWidth={2.2} aria-hidden="true" /></a>
      {nav.map(item => <a key={item.label} href={item.href} aria-current={item.current ? "page" : undefined}>
        <item.Icon size={20} strokeWidth={1.75} aria-hidden="true" />{item.label}
      </a>)}
      <a className="inbox-me" href="#/staff" aria-label="담당자 업무"><User size={16} strokeWidth={1.75} aria-hidden="true" /></a>
    </nav>
    <main className="inbox-list">
      <div className="inbox-list-head">
        <h1>{title}</h1>
        <div className="inbox-tools">
          {mobile && <a className="inbox-icon" href="#/staff" aria-label="담당자 업무"><User size={18} strokeWidth={1.75} aria-hidden="true" /></a>}
          {!recordsOnly && <a className="inbox-icon" href={`#/call?${booking}`} aria-label="안부 전화 예약"><CalendarPlus size={16} strokeWidth={1.75} aria-hidden="true" /></a>}
        </div>
      </div>
      {data.kind === "loading" && <p className="inbox-note" role="status">기록을 불러오고 있어요…</p>}
      {data.kind === "error" && <div className="inbox-note"><p role="alert">{data.message}</p>
        <button type="button" className="inbox-text-btn" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>}
      {data.kind === "ready" && <>
        <div className="inbox-filters">
          <div className="inbox-seg" role="group" aria-label="검토 범위">
            <button type="button" aria-pressed={pendingOnly} onClick={() => showPending(true)}>검토 대기 <b>{waitingCount}</b></button>
            <button type="button" aria-pressed={!pendingOnly} onClick={() => showPending(false)}>전체 <b>{byClient.length}</b></button>
          </div>
          <label className="inbox-filter" htmlFor="inbox-client">
            <span>대상자</span>
            <select id="inbox-client" name="client" value={clientId ?? ""} aria-label="대상자" onChange={event => {
              window.location.hash = historyLink(kind, event.target.value, pendingOnly);
            }}>
              <option value="">전체</option>
              {clientId && !clients.has(clientId) && <option value={clientId}>{data.rows.find(row => row.client_id === clientId)?.alias ?? "선택한 대상자"}</option>}
              {[...clients].sort((a, b) => a[1].localeCompare(b[1], "ko")).map(([id, alias]) => <option value={id} key={id}>{alias}</option>)}
            </select>
          </label>
        </div>
        <div className="inbox-scroll">
          {groups.needs.length > 0 && <section>
            <h2>검토 필요</h2>
            {groups.needs.map(renderRow)}
          </section>}
          {groups.earlier.length > 0 && <section>
            <h2>이전 통화</h2>
            {groups.earlier.map(renderRow)}
          </section>}
          {flat.length === 0 && <div className="inbox-note">
            <p>{pendingOnly ? "검토 대기 중인 기록이 없어요." : recordsOnly ? "아직 종료된 면담 기록이 없어요." : "아직 통화 기록이 없어요."}</p>
            {pendingOnly ? <a href={historyLink(kind, clientId)}>전체 상태 보기</a>
              : clientId ? <a href={historyLink(kind)}>전체 대상자 보기</a>
              : recordsOnly ? <a href="#/calls">통화 목록 보기</a>
              : <a href="#/call?view=booking">첫 안부 전화 예약</a>}
          </div>}
        </div>
      </>}
    </main>
    {showMobileDetail ? preview : !mobile && (preview ?? <section className="inbox-preview inbox-preview-empty" aria-label="통화 미리보기">
      <p>표시할 통화가 없어요.</p>
    </section>)}
    <nav className="inbox-tabs" aria-label="담당자 메뉴">
      {nav.map(item => <a key={item.label} href={item.href} aria-current={item.current ? "page" : undefined}>
        <item.Icon size={22} strokeWidth={1.75} aria-hidden="true" />{item.label}
      </a>)}
    </nav>
  </div>;
}
