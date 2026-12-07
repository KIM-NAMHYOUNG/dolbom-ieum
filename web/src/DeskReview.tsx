import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiErrorMessage, apiErrorStatus, type Turn } from "./api";
import { checklistCaption, detailWhen, evidenceMark, reviewCell, utteranceStamp } from "./callInbox";
import { Icon } from "./icons";
import { recordGroups } from "./interviewRecordGroups";
import { reportLink } from "./route";
import { getInterviewReview, writeInterviewReview, type InterviewReview, type InterviewReviewRow } from "./session-review-api";

type Notice = { error: boolean; text: string; conflict?: boolean };
type UnfinishedReview = {
  revision: string;
  note: string;
  edits: Record<string, string>;
  activeId: string | null;
};
// Keep edits across in-app navigation. Only the server's save and approve actions persist them.
const unfinished = new Map<string, UnfinishedReview>();

function Quote({ turn, review }: { turn: Turn; review: InterviewReview }) {
  const speaker = turn.speaker === "ai" ? review.channel === "visit" ? "면담자" : "돌봄이음" : review.alias.includes("어르신") ? review.alias : `${review.alias} 어르신`;
  return <p className="ci-turn"><span><time dateTime={turn.at ?? undefined}>{utteranceStamp(turn.at,review.started_at,turn.index)}</time> · {speaker}</span>{turn.text}</p>;
}
export default function DeskReview({ review: initial, listStatus, channelLabel, occurredAt, result, dateNavigation, onSaved }: {
  review: InterviewReview; listStatus: "pending" | "draft" | "approved" | null;
  channelLabel: string; occurredAt: string | null; result: string; dateNavigation?: ReactNode; onSaved: (next: InterviewReview) => void;
}) {
  const [restored] = useState(() => {
    const cached = unfinished.get(initial.session_id);
    return initial.can_edit && initial.status !== "approved" && cached?.revision === initial.revision ? cached : null;
  });
  const [review, setReview] = useState(initial);
  const [reviewing, setReviewing] = useState(Boolean(restored));
  const [note, setNote] = useState(restored?.note ?? initial.note);
  const [edits, setEdits] = useState<Record<string, string>>(restored?.edits ?? {});
  const [activeId, setActiveId] = useState<string | null>(restored?.activeId ?? null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const locked = useRef(false);
  const groups = recordGroups(review.rows);
  const [recorded, unrecorded] = groups;
  const active = review.rows.find(row => row.id === activeId) ?? recorded.rows[0] ?? unrecorded.rows[0];
  const writable = review.can_edit && review.status !== "approved";
  const editing = reviewing && writable;
  const dirty = note !== review.note || Object.keys(edits).length > 0;
  const invalid = Object.values(edits).some(text => !text.trim());
  const status = reviewCell(review.status === "approved" ? "approved" : listStatus ?? (writable ? "pending" : null));
  const alias = review.alias.includes("어르신") ? review.alias : `${review.alias} 어르신`;
  const lines = [...new Map(review.rows.flatMap(row => [row.question, row.answer]).filter((v): v is Turn => !!v).map(turn => [turn.index, turn])).values()]
    .sort((a,b) => a.index-b.index);
  useEffect(() => {
    if (!dirty) {
      unfinished.delete(review.session_id);
      return;
    }
    unfinished.set(review.session_id, { revision: review.revision, note, edits, activeId });
  }, [activeId, dirty, edits, note, review.revision, review.session_id]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function accept(next: InterviewReview, text: string) {
    unfinished.delete(next.session_id);
    setReview(next); setNote(next.note); setEdits({}); setConfirm(false);
    setNotice({ error: false, text });
    if (next.status === "approved") setReviewing(false);
    onSaved(next);
  }
  async function persist(approve: boolean) {
    if (locked.current || !writable || invalid) return;
    locked.current = true; setBusy(true); setNotice(null);
    try {
      const summaries = Object.fromEntries(Object.entries(edits).map(([id, value]) => [id, value.trim()]));
      const snapshot = await writeInterviewReview(review, note, summaries, approve);
      accept(snapshot, approve ? "면담 기록을 승인했습니다." : "초안을 저장했습니다.");
    } catch (error) {
      setConfirm(false); setNotice({ error: true, text: apiErrorMessage(error), conflict: apiErrorStatus(error) === 409 });
    } finally { locked.current = false; setBusy(false); }
  }
  async function reload() {
    if (locked.current) return;
    locked.current = true; setBusy(true);
    try { accept(await getInterviewReview(review.session_id,new AbortController().signal), "최신 기록을 불러왔습니다."); }
    catch (error) { setNotice({error:true,text:apiErrorMessage(error),conflict:true}); }
    finally { locked.current=false; setBusy(false); }
  }
  function closeReview() {
    if (dirty && !window.confirm("수정한 내용을 저장하지 않고 검토를 닫을까요?")) return;
    setEdits({}); setNote(review.note); setReviewing(false); setConfirm(false); setNotice(null);
  }
  function renderRow(row: InterviewReviewRow) {
    const chosen = row.id === active?.id;
    const text = edits[row.id] ?? row.summary;
    return <li key={row.id} className={chosen ? "ci-current" : undefined}>
      <button className="ci-checkrow" type="button" aria-pressed={chosen}
        aria-controls="review-row-source" onClick={() => setActiveId(row.id)}>
        <b>{row.label}</b>
        <span className={row.record_status === "unrecorded" ? "ci-missing" : "ci-summary"}>{text}</span>
        <span className="ci-count">{evidenceMark(row)}</span>
      </button>
      {editing && chosen && row.editable && <label className="ci-edit">{row.label} 요약 수정
        <textarea rows={2} maxLength={1000} value={text} disabled={busy || confirm}
          onChange={event => {
            const value = event.target.value;
            setEdits(prev => {
              const next = { ...prev };
              if (value === row.summary) delete next[row.id];
              else next[row.id] = value;
              return next;
            });
            setNotice(null);
          }}/>
      </label>}
    </li>;
  }
  return <article className="ci-sheet" aria-label={alias + " 면담 기록"}>
    <header className="ci-topbar">{dateNavigation ?? <span>{detailWhen(occurredAt)} · {channelLabel} · {result}</span>}
      {writable && (editing ? <button className="ci-secondary" type="button" disabled={busy} onClick={closeReview}>검토 닫기</button> :
        <button className="ci-primary" type="button" onClick={() => {setReviewing(true);setNotice(null);}}>검토하기 <Icon name="arrow-right" size={15}/></button>)}
    </header>
    <div className="ci-doc">
      <div className="rd-title-line"><h1>{alias} 면담 기록</h1>
        <span className={"rd-status rd-" + (review.status === "approved" ? "approved" : listStatus ?? "readonly")}>{status.text === "—" ? "열람 전용" : status.text}</span>
      </div>
      <p className="ci-caption">{checklistCaption(review.rows.length, unrecorded.rows.length)}</p>
      {review.elder_questions.length > 0 && <section className="ci-asked">
        <h3>어르신이 물어보신 말씀 <small>통화에서는 답하지 않았습니다</small></h3>
        <div className="ci-quotes">{review.elder_questions.map(turn => <Quote key={turn.index} turn={turn} review={review}/>)}</div>
      </section>}
      {review.rows.length > 0 && <div className="rd-review-layout"><section className="rd-checks">
        <h3>면담 체크리스트 {editing && <small>면담 요약 수정</small>}</h3>
        {groups.filter(group => group.rows.length > 0).map(group =>
          <section key={group.status} className="ci-record-group" aria-label={group.label + " 항목"}>
            <h4>{group.label} <span>{group.rows.length}개</span></h4>
            <ul className="ci-checklist">{group.rows.map(renderRow)}</ul>
          </section>
        )}</section>
        {active && <section id="review-row-source" className="ci-evidence" aria-label={active.label+" 대화 원문"}>
          <h3>{active.label} <small>대화 원문</small></h3>
          {(active.question || active.answer) && <div className="ci-quotes">{[active.question, active.answer].map(turn => turn && <Quote turn={turn} review={review} key={turn.index}/>)}</div>}
          {!active.answer && <p className="ci-muted">이 항목에 연결된 답변 원문이 없습니다.</p>}
        </section>}
      </div>}
      {editing && <section className="ci-review-form" aria-label="면담 편집">
        <label>담당자 메모<textarea rows={3} maxLength={4000} value={note} disabled={busy || confirm} onChange={e=>{setNote(e.target.value);setNotice(null);}}/></label>
        {confirm ? <div className="ci-actions" role="group" aria-label="승인 확인"><p>승인하면 이 기록은 읽기 전용으로 보관됩니다.</p>
          <button className="ci-secondary" type="button" disabled={busy} onClick={()=>setConfirm(false)}>취소</button>
          <button className="ci-primary" type="button" autoFocus disabled={busy} onClick={()=>void persist(true)}>승인 확정</button></div>
        : <div className="ci-actions"><button className="ci-secondary" type="button" disabled={busy || invalid} onClick={()=>void persist(false)}>초안 저장</button>
          <button className="ci-primary" type="button" disabled={busy || invalid} onClick={()=>{setNotice(null);setConfirm(true);}}>검토 후 승인</button></div>}
      </section>}
      {!editing && review.note && <section className="ci-memo"><h3>담당자 메모</h3><p>{review.note}</p></section>}
      {notice && <div className="ci-feedback" role={notice.error ? "alert" : "status"}>{notice.text}{notice.conflict && <button type="button" disabled={busy} onClick={()=>void reload()}>최신 기록 열기</button>}</div>}
      {!writable && review.read_only_reason && <p className="ci-muted">{review.read_only_reason}</p>}
      <div className="ci-related">
        {lines.length > 0 && <details><summary>연결된 근거 발화 {lines.length}개</summary><div className="ci-quotes">{lines.map(turn=><Quote key={turn.index} turn={turn} review={review}/>)}</div></details>}
        <a href={reportLink(review.session_id)}>원본 면담 결과지 <Icon name="arrow-up-right" size={13}/></a>
      </div>
    </div>
  </article>;
}
