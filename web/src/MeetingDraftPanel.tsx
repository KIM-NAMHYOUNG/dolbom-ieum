import { useEffect, useId, useState } from "react";
import { apiErrorMessage, apiErrorStatus, downloadMeetingDraft, getMeetingDraft, getMeetingDrafts, previewMeetingDraft, saveMeetingDraft } from "./api";
import type { MeetingDraft, RecordDraft } from "./api";
import { canRestoreMeeting, clearMeetingRecovery, readMeetingRecovery, writeMeetingRecovery } from "./meetingRecovery";
import type { MeetingRecovery } from "./meetingRecovery";
import RecordDraftEvidence from "./RecordDraftEvidence";
import "./meeting-draft.css";

type Action = "create" | "open" | "save" | "export" | "restore";
const actionText: Record<Action, string> = {
  create: "회의 자료 초안을 저장하고 있어요…", open: "회의 자료를 열고 있어요…",
  save: "수정 내용을 저장하고 있어요…", export: "파일을 내려받고 있어요…", restore: "임시 편집을 확인하고 있어요…",
};
const sameIds = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((id, index) => id === [...b].sort()[index]);

export default function MeetingDraftPanel({ record, disabled, onConflict, onDirtyChange }: {
  record: RecordDraft; disabled: boolean; onConflict: () => void; onDirtyChange?: (dirty: boolean) => void;
}) {
  const fieldId = useId();
  const candidates = record.sentences.filter(({ fact_refs }) => fact_refs.length > 0);
  const initialSelection = () => candidates.filter(({ field }) => field === "plan_review").map(({ id }) => id);
  const [requested, setRequested] = useState(false);
  const [selected, setSelected] = useState(initialSelection);
  const [meeting, setMeeting] = useState<MeetingDraft | null>(null);
  const [saved, setSaved] = useState<MeetingDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [recovery, setRecovery] = useState<MeetingRecovery | null>(null);
  const [notes, setNotes] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const outdated = meeting?.source_outdated || (meeting !== null && meeting.source_revision !== record.revision);
  const dirty = meeting !== null && !outdated && (
    notes !== meeting.staff_notes || !sameIds(selected, meeting.reasons.map(({ id }) => id))
    || options.length !== meeting.service_review_options.length
    || options.some((option, index) => option !== meeting.service_review_options[index])
  );
  const blocked = disabled || busy !== null || recovery !== null;
  const recoverable = recovery !== null && canRestoreMeeting(recovery, record.revision, saved);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setListError(null);
    void getMeetingDrafts(record.id, controller.signal).then((items) => {
      if (!controller.signal.aborted) { setSaved(items); setRecovery(readMeetingRecovery(record.id)); }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setListError(apiErrorMessage(reason));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [record.id, reload]);

  useEffect(() => { onDirtyChange?.(dirty || recovery !== null); }, [dirty, recovery, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!meeting || recovery || outdated) return;
    if (dirty) writeMeetingRecovery({
      meeting_id: meeting.id, record_id: record.id, source_revision: meeting.source_revision,
      meeting_revision: meeting.revision, sentence_ids: selected, staff_notes: notes,
      service_review_options: options, saved_at: Date.now(),
    });
    else clearMeetingRecovery(record.id);
  }, [dirty, meeting, recovery, outdated, record.id, selected, notes, options]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  function accept(item: MeetingDraft) {
    setMeeting(item);
    setSelected(item.reasons.map(({ id }) => id));
    setNotes(item.staff_notes);
    setOptions(item.service_review_options);
    setRequested(true);
    setSaved((current) => [item, ...current.filter(({ id }) => id !== item.id)]);
  }

  async function act(action: Action, id?: string) {
    if (disabled || busy || (recovery && action !== "restore")) return;
    if (action === "open" && dirty && !window.confirm("저장하지 않은 회의 자료 편집을 버리고 열까요?")) return;
    setBusy(action); setError(null); setNotice(null);
    try {
      if (action === "create") {
        if (!requested || selected.length === 0) return;
        accept(await previewMeetingDraft(record.id, { revision: record.revision, plan_review_needed: true, sentence_ids: selected }));
        setNotice("회의 자료 초안을 저장했어요. 저장된 의견은 다시 열어 이어 쓸 수 있어요.");
      } else if (action === "open" && id) {
        accept(await getMeetingDraft(id));
      } else if (action === "restore" && recovery) {
        const item = await getMeetingDraft(recovery.meeting_id);
        if (!canRestoreMeeting(recovery, record.revision, [item])) {
          setSaved((current) => [item, ...current.filter(({ id }) => id !== item.id)]);
          setError("원본 또는 저장된 회의 자료가 바뀌어 임시 편집을 적용할 수 없어요. 임시 편집을 버리고 최신 자료를 열어 주세요.");
          return;
        }
        accept(item);
        setSelected(recovery.sentence_ids); setNotes(recovery.staff_notes); setOptions(recovery.service_review_options);
        setRecovery(null);
        setNotice("이 탭에 임시 보관한 편집을 복원했어요. 내용을 확인한 뒤 수정 저장을 눌러 주세요.");
      } else if (action === "save" && meeting) {
        accept(await saveMeetingDraft(meeting.id, {
          revision: meeting.revision, sentence_ids: selected, staff_notes: notes, service_review_options: options,
        }));
        setNotice("담당자 의견과 검토 문장을 저장했어요.");
      } else if (action === "export" && meeting) {
        await downloadMeetingDraft(meeting);
        setNotice("저장된 회의 자료 초안을 내려받았어요.");
      }
    } catch (reason) {
      if (apiErrorStatus(reason) === 409 && meeting) {
        try {
          const latest = await getMeetingDraft(meeting.id);
          if (latest.source_outdated) {
            setMeeting({ ...meeting, source_outdated: true });
            if (latest.source_revision === record.revision) onConflict();
          }
        } catch { /* Preserve the editor if checking the latest copy also fails. */ }
      }
      setError(apiErrorMessage(reason));
      if (apiErrorStatus(reason) === 409 && action === "create") onConflict();
    } finally { setBusy(null); }
  }

  function resetForNew() {
    if (dirty && !window.confirm("저장하지 않은 회의 자료 편집을 버릴까요?")) return;
    clearMeetingRecovery(record.id);
    setMeeting(null); setSelected(initialSelection()); setNotes(""); setOptions([]); setRequested(true); setError(null);
    setNotice("최신 모니터링 기록에서 근거를 선택해 새 초안을 저장해 주세요. 이전 자료의 의견은 그대로 보관됩니다.");
  }

  if (candidates.length === 0 && saved.length === 0 && !recovery) return null;
  return <div className="draft-field meeting-draft">
    <h3>통합지원회의 상정 자료</h3>
    <p className="helper">담당자가 계획 변경 검토가 필요하다고 판단했을 때 작성합니다. 회의 자료는 계속 초안으로 보관되며, 서비스 변경을 확정하지 않습니다.</p>
    {loading && <p role="status">저장된 회의 자료를 불러오고 있어요…</p>}
    {listError && <p role="alert">{listError} <button type="button" className="secondary" disabled={blocked} onClick={() => setReload((v) => v + 1)}>회의 자료 다시 불러오기</button></p>}
    {recovery && <div className="meeting-recovery" role="status">
      <p>{recoverable ? "이 탭에 저장하지 않은 회의 자료 편집이 있어요. 8시간 이내이며 원본과 저장 버전이 같은 경우에만 복원합니다." : "임시 회의 편집의 보관 시간이 지났거나 원본·저장 버전이 바뀌어 복원할 수 없어요."}</p>
      <button type="button" className="secondary" disabled={disabled || busy !== null || !recoverable} onClick={() => void act("restore")}>회의 편집 복원</button>
      <button type="button" className="secondary" disabled={disabled || busy !== null} onClick={() => {
        clearMeetingRecovery(record.id); setRecovery(null); setError(null);
      }}>임시 회의 편집 버리기</button>
    </div>}
    {saved.length > 0 && <div className="meeting-saved-list">
      <h4>저장된 회의 초안</h4>
      {saved.map((item) => <button key={item.id} type="button" className="secondary" disabled={blocked}
        onClick={() => void act("open", item.id)}>
        이 기록의 회의 자료 버전 {item.revision}{item.source_outdated ? " · 원본 변경됨" : ""} 열기
      </button>)}
    </div>}
    {!requested && <button type="button" className="secondary" disabled={blocked || candidates.length === 0}
      onClick={() => setRequested(true)}>계획 변경 검토가 필요해요</button>}
    {requested && <>
      {outdated ? <div className="meeting-outdated" role="alert">
        <p>이 자료의 원본 모니터링 기록이 바뀌었어요. 이전 내용은 확인할 수 있고, 편집과 내보내기는 최신 기록으로 새로 만든 뒤 할 수 있어요.</p>
        <button type="button" className="secondary" disabled={blocked} onClick={resetForNew}>최신 기록으로 새 회의 초안 만들기</button>
      </div> : <fieldset className="meeting-evidence-choice" disabled={blocked}>
        <legend>계획 변경 검토에 사용할 근거 선택</legend>
        {candidates.map((sentence) => <label key={sentence.id}>
          <input type="checkbox" checked={selected.includes(sentence.id)} onChange={(event) => {
            setSelected((current) => event.target.checked ? [...current, sentence.id] : current.filter((id) => id !== sentence.id));
            setNotice(null);
          }} />
          <span>{sentence.text}</span>
        </label>)}
      </fieldset>}
      {!meeting && <button type="button" className="secondary" disabled={blocked || selected.length === 0} onClick={() => void act("create")}>회의 자료 초안 만들기</button>}
      {busy && <p role="status">{actionText[busy]}</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {meeting && <article className="meeting-preview" aria-label="통합지원회의 상정 자료 초안">
        <div className="badge-list">
          <span className="badge draft-status-draft">초안</span>
          {meeting.reasons.some(({ fact_refs }) => fact_refs.some(({ session_id }) => session_id.startsWith("demo-"))) && <span className="badge">모의 데이터</span>}
          <span>{meeting.period_start} ~ {meeting.period_end} · 회의 자료 버전 {meeting.revision}</span>
        </div>
        <h4>원본 모니터링 기록에서 선택한 변화와 근거</h4>
        <p className="helper">아래 내용은 저장 당시의 원본 기록입니다. 근거 발화는 이 화면에서 수정하지 않습니다.</p>
        {meeting.reasons.map((reason) => <div className="draft-sentence" key={reason.id}>
          <p className="draft-sentence-text">{reason.text}</p>
          {reason.edited && <p className="helper">원본 모니터링 기록에서 담당자가 수정한 문장</p>}
          <RecordDraftEvidence refs={reason.fact_refs} />
        </div>)}
        <label htmlFor={`${fieldId}-notes`}>담당자 검토 의견</label>
        <textarea id={`${fieldId}-notes`} value={notes} maxLength={6000} rows={4} disabled={blocked || !!outdated} onChange={(event) => setNotes(event.target.value)} />
        <p className="helper">담당자가 작성한 의견입니다. 대화에서 확인된 사실과 구분해 보관합니다.</p>
        <h4>검토할 서비스 변경</h4>
        <p className="helper">{meeting.service_options_edited ? "담당자가 편집한 검토 문장" : "시스템이 제안한 검토 문장"} · 변경 여부는 담당자가 판단합니다.</p>
        {options.map((option, index) => <div className="meeting-option-editor" key={index}>
          <label htmlFor={`${fieldId}-option-${index}`}>서비스 검토 문장 {index + 1}</label>
          <textarea id={`${fieldId}-option-${index}`} value={option} maxLength={2000} rows={2} disabled={blocked || !!outdated}
            onChange={(event) => setOptions((current) => current.map((value, position) => position === index ? event.target.value : value))} />
          <button type="button" className="secondary" disabled={blocked || !!outdated || options.length <= 1}
            onClick={() => setOptions((current) => current.filter((_, position) => position !== index))}>검토 문장 {index + 1} 삭제</button>
        </div>)}
        <button type="button" className="secondary" disabled={blocked || !!outdated || options.length >= 20} onClick={() => setOptions((current) => [...current, ""])}>서비스 검토 문장 추가</button>
        {meeting.service_options_edited && <details><summary>처음 제안된 검토 문장</summary>
          <ul>{meeting.original_service_review_options.map((option, index) => <li key={index}>{option}</li>)}</ul>
        </details>}
        {dirty && <p className="helper">아직 저장하지 않은 회의 자료 수정이 있어요. 저장한 뒤 내려받을 수 있어요.</p>}
        <div className="draft-actions">
          <button type="button" className="secondary" disabled={blocked || !!outdated || !dirty || selected.length === 0 || options.some((option) => !option.trim())} onClick={() => void act("save")}>회의 자료 수정 저장</button>
          <button type="button" className="secondary" disabled={blocked || dirty || !!outdated} onClick={() => void act("export")}>회의 자료 초안 내려받기</button>
        </div>
      </article>}
    </>}
  </div>;
}
