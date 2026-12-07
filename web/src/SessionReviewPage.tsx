import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Pencil, X } from "lucide-react";
import { apiErrorMessage, apiErrorStatus } from "./api";
import type { Turn } from "./api";
import { reportLink } from "./route";
import { getInterviewReview, writeInterviewReview } from "./session-review-api";
import type { InterviewReview, InterviewReviewRow } from "./session-review-api";
import "./session-review.css";

const dateFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
});
const clockFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

function TurnStamp({ turn, startedAt }: { turn: Turn; startedAt: string | null }) {
  if (!turn.at) return <span>발화 {turn.index}번</span>;
  const stamp = new Date(turn.at);
  const elapsed = startedAt ? Math.floor((stamp.getTime() - Date.parse(startedAt)) / 1000) : -1;
  const clock = clockFormat.format(stamp);
  const label = elapsed < 0 ? clock : [Math.floor(elapsed / 60), elapsed % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
  return <time dateTime={turn.at} title={clock}>{label}</time>;
}

function EvidencePanel({ review, row, close }: { review: InterviewReview; row: InterviewReviewRow; close: () => void }) {
  return <aside className="srv-evidence" id="review-evidence" aria-labelledby="review-evidence-title" tabIndex={-1}>
    <div className="srv-heading-row">
      <h2 id="review-evidence-title">근거 발화</h2>
      <button type="button" className="srv-icon" aria-label="근거 발화 닫기" onClick={close}><X size={19} /></button>
    </div>
    <div className="srv-evidence-item"><small>선택한 항목</small><h3>{row.label}</h3></div>
    {[row.question, row.answer].map(turn => turn && <div className="srv-turn" key={turn.index}>
      <div><TurnStamp turn={turn} startedAt={review.started_at} /><strong>{turn.speaker === "ai" ? review.channel === "visit" ? "면담자" : "돌봄이음" : review.alias}</strong></div>
      <p>{turn.text}</p>
    </div>)}
  </aside>;
}

type FormNotice = { error: boolean; text: string; conflict?: boolean };
function ReviewForm({ initial, listHref }: { initial: InterviewReview; listHref: string }) {
  const [review, setReview] = useState(initial);
  const [selected, setSelected] = useState<string | null>(() =>
    window.matchMedia("(max-width: 760px)").matches ? null : initial.rows.find(row => row.answer)?.id ?? null);
  const [note, setNote] = useState(initial.note);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<{ rowId: string; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<FormNotice | null>(null);
  const locked = useRef(false);
  const activeRow = review.rows.find(row => row.id === selected && row.answer);
  const writable = review.can_edit && review.status !== "approved";
  const dirty = note !== review.note || Object.keys(edits).length > 0 || Boolean(
    editor && editor.text !== (edits[editor.rowId] ?? review.rows.find(row => row.id === editor.rowId)?.summary),
  );
  const evidenceId = (id: string) => "review-origin-" + encodeURIComponent(id);
  const editId = (id: string) => "review-edit-" + encodeURIComponent(id);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function closeEvidence() {
    setSelected(null);
    if (selected) document.getElementById(evidenceId(selected))?.focus();
  }
  function showEvidence(id: string) {
    setSelected(id);
    if (window.matchMedia("(max-width: 760px)").matches) {
      requestAnimationFrame(() => document.getElementById("review-evidence")?.focus());
    }
  }
  function pendingEdits() {
    if (!editor) return edits;
    const changes = { ...edits };
    const text = editor.text.trim();
    if (text === review.rows.find(row => row.id === editor.rowId)?.summary) delete changes[editor.rowId];
    else changes[editor.rowId] = text;
    return changes;
  }
  function finishEdit(keep: boolean) {
    if (!editor || (keep && !editor.text.trim())) return;
    if (keep) setEdits(pendingEdits());
    const id = editor.rowId;
    setEditor(null);
    requestAnimationFrame(() => document.getElementById(editId(id))?.focus());
  }
  function accept(snapshot: InterviewReview) {
    setReview(snapshot); setNote(snapshot.note); setEdits({}); setEditor(null); setConfirm(false);
  }
  async function persist(approve: boolean) {
    if (locked.current || !writable || (editor && !editor.text.trim())) return;
    locked.current = true; setBusy(true); setNotice(null);
    try {
      const next = await writeInterviewReview(review, note, pendingEdits(), approve);
      accept(next);
      setNotice({ error: false, text: approve ? "면담 기록을 승인했습니다." : "초안을 저장했습니다." });
    } catch (error) {
      setConfirm(false);
      setNotice({ error: true, text: apiErrorMessage(error), conflict: apiErrorStatus(error) === 409 });
    } finally {
      locked.current = false; setBusy(false);
    }
  }
  async function reload() {
    if (locked.current) return;
    locked.current = true; setBusy(true);
    try {
      accept(await getInterviewReview(review.session_id, new AbortController().signal));
      setNotice({ error: false, text: "최신 기록을 불러왔습니다." });
    } catch (error) {
      setNotice({ error: true, text: apiErrorMessage(error), conflict: true });
    } finally { locked.current = false; setBusy(false); }
  }

  const approved = review.status === "approved";
  const status = approved ? "승인 완료" : writable ? "검토 중" : "조회";
  const channel = review.channel === "web" ? "웹 안부 전화" : review.channel === "demo" ? "모의 안부 전화" : review.channel === "visit" ? "대면 면담" : "안부 면담";
  const mutating = busy || confirm;
  return <main className="srv-page">
    <header className="srv-pagehead">
      <div className="srv-title-row"><h1>면담 기록 검토</h1><span className="srv-status">{status}</span></div>
      <div className="srv-meta"><span>{review.alias}</span>{review.started_at && <time dateTime={review.started_at}>{dateFormat.format(new Date(review.started_at))}</time>}<span>{channel}</span></div>
    </header>
    <div className={"srv-workspace" + (activeRow ? " srv-split" : "")}>
      <section className="srv-checklist" aria-labelledby="review-checklist-title">
        <div className="srv-heading-row"><h2 id="review-checklist-title">면담 체크리스트</h2><span>{review.rows.length}개 항목</span></div>
        {review.rows.length > 0 ? <table className="srv-rows">
          <thead><tr><th scope="col">항목</th><th scope="col">면담 결과</th><th scope="col">근거</th></tr></thead>
          <tbody>{review.rows.map(row => <tr key={row.id} className={activeRow?.id === row.id ? "srv-selected" : undefined}>
            <th scope="row">{row.label}</th>
            <td>{editor?.rowId === row.id ? <div className="srv-edit">
              <label className="srv-sr" htmlFor="review-summary-input">{row.label} 기록 문구</label>
              <textarea id="review-summary-input" rows={2} autoFocus maxLength={1000} disabled={mutating} value={editor.text}
                onChange={event => setEditor({ rowId: row.id, text: event.target.value })}
                onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); finishEdit(false); } }} />
              <div><button type="button" disabled={!editor.text.trim() || mutating} onClick={() => finishEdit(true)}>반영</button>
                <button type="button" disabled={mutating} onClick={() => finishEdit(false)}>취소</button></div>
            </div> : <div className="srv-summary"><span>{edits[row.id] ?? row.summary}</span>
              {writable && row.editable && <button type="button" className="srv-pencil" id={editId(row.id)}
                disabled={mutating || editor !== null} title="기록 수정" aria-label={row.label + " 기록 수정"}
                onClick={() => { setEditor({ rowId: row.id, text: edits[row.id] ?? row.summary }); setSelected(row.answer ? row.id : null); setNotice(null); }}>
                <Pencil size={14} aria-hidden="true" /></button>}</div>}</td>
            <td>{row.answer ? <button type="button" className="srv-source-link" id={evidenceId(row.id)}
              aria-label={row.label + " 근거 발화 보기"} aria-controls={activeRow ? "review-evidence" : undefined}
              aria-expanded={activeRow?.id === row.id} onClick={() => showEvidence(row.id)}>발화 보기 <ChevronRight size={14}/></button>
              : <span className="srv-no-source">없음</span>}</td>
          </tr>)}</tbody>
        </table> : <p className="srv-empty">{review.session_state === "no_answer" ? "응답이 없어 확인할 면담 발화가 없습니다." : "정리된 면담 항목이 없습니다."}</p>}
        <div className="srv-note"><label htmlFor="review-note">담당자 메모</label>
          <textarea id="review-note" rows={4} maxLength={4000} readOnly={!writable} disabled={mutating} value={note}
            placeholder={writable ? "추가로 확인한 내용이나 다음 통화 때 물어볼 점을 적어 주세요." : "작성된 메모가 없습니다."}
            onChange={event => { setNote(event.target.value); setNotice(null); }} /></div>
        {!writable && review.read_only_reason && <p className="srv-readonly">{review.read_only_reason}
          {!approved && review.session_state !== "no_answer" && <button type="button" disabled={busy} onClick={() => void reload()}>새로 확인</button>}</p>}
        {writable && <div className="srv-actions">
          {confirm ? <div className="srv-confirm" role="group" aria-label="승인 확인">
            <p>현재 문구와 메모를 승인할까요? 승인하면 기록이 읽기 전용으로 바뀝니다.</p>
            <div><button type="button" autoFocus disabled={busy} onClick={() => setConfirm(false)}>취소</button>
              <button className="srv-primary" type="button" disabled={busy} onClick={() => void persist(true)}>승인 확정</button></div>
          </div> : <><button type="button" disabled={busy || Boolean(editor && !editor.text.trim())} onClick={() => void persist(false)}>초안 저장</button>
            <button type="button" className="srv-primary" disabled={busy || Boolean(editor && !editor.text.trim())} onClick={() => { setNotice(null); setConfirm(true); }}>검토 후 승인</button></>}
        </div>}
        {notice && <div className="srv-notice" role={notice.error ? "alert" : "status"}><p>{notice.text}</p>
          {notice.conflict && <button type="button" disabled={busy} onClick={() => void reload()}>{dirty ? "내 변경을 버리고 최신 기록 열기" : "최신 기록 열기"}</button>}</div>}
      </section>
      {activeRow && <EvidencePanel review={review} row={activeRow} close={closeEvidence} />}
    </div>
    <nav className="srv-footer" aria-label="관련 기록"><a href={listHref}><ArrowLeft size={14} />통화 목록</a>
      <a href={reportLink(review.session_id)}>원본 면담 결과지 · 인쇄</a></nav>
  </main>;
}

export default function SessionReviewPage({ sessionId, listHref = "#/records" }: { sessionId: string | null; listHref?: string }) {
  const [data, setData] = useState<InterviewReview | null>(null);
  const [error, setError] = useState<{ sessionId: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    setData(null); setError(null);
    getInterviewReview(sessionId, controller.signal).then(snapshot => {
      if (!controller.signal.aborted) setData(snapshot);
    }, reason => {
      if (!controller.signal.aborted) setError({ sessionId, message: apiErrorMessage(reason) });
    });
    return () => controller.abort();
  }, [sessionId, retry]);
  useEffect(() => {
    const previous = document.title;
    document.title = "면담 기록 검토 · 돌봄이음";
    window.scrollTo(0, 0);
    return () => { document.title = previous; };
  }, [sessionId]);
  if (data && data.session_id === sessionId) return <ReviewForm key={sessionId} initial={data} listHref={listHref} />;
  const message = !sessionId ? "통화 목록에서 면담 기록을 선택해 주세요." : error?.sessionId === sessionId ? error.message : null;
  return <main className="srv-page srv-load"><h1>면담 기록 검토</h1>
    {message ? <><p role="alert">{message}</p>{sessionId && <button type="button" onClick={() => setRetry(n => n + 1)}>다시 불러오기</button>} <a href={listHref}>통화 목록</a></> :
      <p role="status">면담 기록을 불러오고 있습니다…</p>}
  </main>;
}
