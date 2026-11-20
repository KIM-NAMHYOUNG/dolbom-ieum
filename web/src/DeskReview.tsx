import { useEffect, useRef, useState } from "react";
import { apiErrorMessage, apiErrorStatus } from "./api";
import type { Turn } from "./api";
import { utteranceStamp } from "./callInbox";
import { Icon } from "./icons";
import { reportLink } from "./route";
import { getInterviewReview, writeInterviewReview } from "./session-review-api";
import type { InterviewReview, InterviewReviewRow } from "./session-review-api";

type Notice = { error: boolean; text: string; conflict?: boolean };
type Speech = { kind: "question" | "answer"; turn: Turn };

const seoulDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function whenLabel(iso: string | null) {
  if (!iso) return "시각 미기록";
  const parts = seoulDate.formatToParts(new Date(iso));
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "";
  return `${pick("year")}. ${Number(pick("month"))}. ${Number(pick("day"))}. ${pick("hour")}:${pick("minute")}`;
}

function speechFor(row: InterviewReviewRow): Speech[] {
  const lines: Speech[] = [];
  if (row.question) lines.push({ kind: "question", turn: row.question });
  if (row.answer) lines.push({ kind: "answer", turn: row.answer });
  return lines;
}

function SpeechLines({ lines, review, bubbles = false }: { lines: Speech[]; review: InterviewReview; bubbles?: boolean }) {
  return <div className={bubbles ? "bubbles" : "quotes"}>{lines.map(line => <div className={"turn " + line.kind} key={line.turn.index + line.kind}>
    <div className="by">
      <b>{line.kind === "question" ? "돌봄이음" : review.alias}</b>
      <time dateTime={line.turn.at ?? undefined}>{utteranceStamp(line.turn.at, review.started_at, line.turn.index)}</time>
    </div>
    <p>{line.turn.text}</p>
  </div>)}</div>;
}

function badge(review: InterviewReview, listStatus: "pending" | "draft" | "approved" | null) {
  if (review.status === "approved" || listStatus === "approved") return { tone: "approved", text: "승인 완료" };
  if (listStatus === "draft") return { tone: "draft", text: "임시저장" };
  if (review.session_state === "no_answer") return { tone: "missed", text: "부재중" };
  return { tone: "pending", text: "검토 대기" };
}

export default function DeskReview({
  review: initial, listStatus, channelLabel, onBack, onSaved,
}: {
  review: InterviewReview;
  listStatus: "pending" | "draft" | "approved" | null;
  channelLabel: string;
  onBack: () => void;
  onSaved: (next: InterviewReview) => void;
}) {
  const [review, setReview] = useState(initial);
  const [note, setNote] = useState(initial.note);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<{ rowId: string; text: string } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(() =>
    (initial.rows.find(row => row.label === "외출" && (row.answer || row.question))
      ?? initial.rows.find(row => row.answer)
      ?? initial.rows.find(row => row.question))?.id ?? null);
  const [tab, setTab] = useState<"check" | "speech">("check");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const locked = useRef(false);
  const writable = review.can_edit && review.status !== "approved";
  const summaryOf = (row: InterviewReviewRow) => editor?.rowId === row.id ? editor.text : (edits[row.id] ?? row.summary);
  const dirty = note !== review.note || Object.keys(edits).length > 0 || Boolean(editor && editor.text !== (edits[editor.rowId] ?? review.rows.find(row => row.id === editor.rowId)?.summary));
  const invalid = review.rows.some(row => !summaryOf(row).trim());
  const lines = review.rows.flatMap(speechFor).sort((a, b) => a.turn.index - b.turn.index);
  const status = badge(review, listStatus);
  const mutating = busy || confirm;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function pendingEdits() {
    const changes = { ...edits };
    if (!editor) return changes;
    const text = editor.text.trim();
    const original = review.rows.find(row => row.id === editor.rowId)?.summary;
    if (text === original) delete changes[editor.rowId];
    else changes[editor.rowId] = text;
    return changes;
  }
  function accept(snapshot: InterviewReview, text: string) {
    setReview(snapshot);
    setNote(snapshot.note);
    setEdits({});
    setEditor(null);
    setConfirm(false);
    setNotice({ error: false, text });
    onSaved(snapshot);
  }
  async function persist(approve: boolean) {
    if (locked.current || !writable || invalid) return;
    locked.current = true;
    setBusy(true);
    setNotice(null);
    try {
      accept(await writeInterviewReview(review, note, pendingEdits(), approve), approve ? "면담 기록을 승인했습니다." : "초안을 저장했습니다.");
    } catch (error) {
      setConfirm(false);
      setNotice({ error: true, text: apiErrorMessage(error), conflict: apiErrorStatus(error) === 409 });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const snapshot = await getInterviewReview(review.session_id, new AbortController().signal);
      accept(snapshot, "최신 기록을 불러왔습니다.");
    } catch (error) {
      setNotice({ error: true, text: apiErrorMessage(error), conflict: true });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const actions = writable && (confirm ? <div className="confirm" role="group" aria-label="승인 확인">
    <p>승인한 기록은 읽기 전용으로 보관됩니다.</p>
    <button className="btn ghost" type="button" onClick={() => setConfirm(false)} autoFocus disabled={busy}>취소</button>
    <button className="btn primary" type="button" disabled={busy} onClick={() => void persist(true)}><Icon name="check" size={15} />승인 확정</button>
  </div> : <>
    <button className="btn ghost" type="button" disabled={busy || invalid} onClick={() => void persist(false)}>초안 저장</button>
    <button className="btn primary" type="button" disabled={busy || invalid} onClick={() => { setEditor(null); setNotice(null); setConfirm(true); }}>
      <Icon name="check" size={15} />검토 후 승인
    </button>
  </>);
  return <article className="sheet" aria-label={review.alias + " 면담 기록"}>
    <header className="sheet-head">
      <i aria-hidden="true">{review.alias.trim().slice(0, 1)}</i>
      <div>
        <h2>{review.alias.includes("어르신") ? review.alias : `${review.alias} 어르신`}</h2>
        <p>{whenLabel(review.started_at)} · {channelLabel}</p>
      </div>
      <span className={"badge is-" + (status.tone === "approved" ? "ok" : status.tone === "pending" ? "wait" : status.tone === "draft" ? "draft" : "text")}>{status.text}</span>
      <div className="sheet-actions">{actions}</div>
    </header>
    <div className="tabs" role="group" aria-label="면담 보기 방식">
      <button type="button" aria-pressed={tab === "check"} onClick={() => setTab("check")}>면담 체크리스트 <span>{review.rows.length}</span></button>
      <button type="button" aria-pressed={tab === "speech"} onClick={() => setTab("speech")}>전체 발화 <span>{lines.length}</span></button>
    </div>
    <div className="sheet-body">
      {tab === "check" ? <section aria-label="면담 체크리스트">
        {review.rows.length > 0 ? review.rows.map(row => {
          const evidence = speechFor(row);
          const opened = expanded === row.id && evidence.length > 0;
          const editing = editor?.rowId === row.id;
          const panelId = "evidence-" + review.session_id + "-" + row.id;
          const summary = summaryOf(row);
          return <div className={"check" + (opened ? " open" : "")} key={row.id}>
            <div className="check-row">
              <h3>{row.label}</h3>
              <div className="summary">
                {editing ? <div className="edit">
                  <textarea autoFocus rows={2} aria-label={row.label + " 요약 수정"} value={editor.text} maxLength={1000} disabled={mutating}
                    onChange={event => setEditor({ ...editor, text: event.target.value })} />
                  <div>
                    <button type="button" disabled={mutating} onClick={() => setEditor(null)}>취소</button>
                    <button type="button" disabled={mutating || !editor.text.trim()} onClick={() => {
                      const text = editor.text.trim();
                      setEdits(current => {
                        const next = { ...current };
                        if (text === row.summary) delete next[row.id];
                        else next[row.id] = text;
                        return next;
                      });
                      setEditor(null);
                    }}>반영</button>
                  </div>
                </div> : <>
                  <span>{summary || "확인 필요"}</span>
                  {writable && row.editable && <button type="button" className="pencil" disabled={editor !== null || mutating}
                    aria-label={row.label + " 요약 수정"} title="요약 수정"
                    onClick={() => { setEditor({ rowId: row.id, text: summary }); setNotice(null); }}>
                    <Icon name="edit" size={14} />
                  </button>}
                </>}
              </div>
              {evidence.length > 0 ? <button className="source" type="button" aria-label={row.label + " 근거 발화"}
                aria-expanded={opened} aria-controls={opened ? panelId : undefined}
                onClick={() => setExpanded(opened ? null : row.id)}>발화 <Icon name="chevron-down" size={14} /></button>
                : <span className="none">없음</span>}
            </div>
            {opened && <div className="evidence" id={panelId} role="region" aria-label={row.label + " 근거 원문"}>
              <strong>근거 발화</strong>
              <SpeechLines lines={evidence} review={review} />
              {!row.answer && <p className="muted">이 질문에 연결된 답변이 없습니다.</p>}
            </div>}
          </div>;
        }) : <p className="muted">{review.session_state === "no_answer" ? "연결되지 않은 통화입니다. 검토할 면담 항목이 없습니다." : "이 통화에 연결된 면담 항목이 없습니다."}</p>}
      </section> : <section aria-label="전체 발화">
        {lines.length ? <SpeechLines lines={lines} review={review} bubbles /> : <p className="muted">저장된 발화가 없습니다.</p>}
      </section>}
    </div>
    <footer className="composer">
      {review.session_state !== "no_answer" && <label>
        담당자 메모
        <textarea id={"note-" + review.session_id} rows={2} value={note} readOnly={!writable} disabled={mutating} maxLength={4000}
          placeholder={writable ? "다음 통화에서 확인할 내용을 남겨 주세요." : "작성된 메모가 없습니다."}
          onChange={event => { setNote(event.target.value); setNotice(null); }} />
      </label>}
      <div className="composer-bar">
        <span role={notice?.error ? "alert" : "status"}>{notice?.text || (dirty ? "저장할 변경 사항이 있어요" : review.read_only_reason ?? "")}</span>
        {actions}
        {notice?.conflict && <button className="btn ghost" type="button" disabled={busy} onClick={() => void reload()}>최신 기록 열기</button>}
        <a href={reportLink(review.session_id)}>원본 면담 결과지</a>
      </div>
    </footer>
    <button className="sr-back" type="button" onClick={onBack}>통화 목록</button>
  </article>;
}
