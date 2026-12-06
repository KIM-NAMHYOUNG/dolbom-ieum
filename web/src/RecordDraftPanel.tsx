import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { apiErrorMessage, apiErrorStatus, approveDraft, createDraft, downloadDraft, getClientDrafts, getDraft, getDraftSourceStatus, refreshDraft, saveDraft } from "./api";
import type { DomainSpec, DraftEvidence, DraftField, DraftPeriod, DraftSentence, DraftSourceStatus, RecordDraft, SessionView } from "./api";
import MeetingDraftPanel from "./MeetingDraftPanel";
import { formatStartTime } from "./presentation";
import RecordDraftEvidence, { matchesDraftQuote } from "./RecordDraftEvidence";
import { clearDraftRecovery, readDraftRecovery, saveDraftRecovery } from "./sessionRecovery";
import "./record-draft-template.css";

const fields: { id: DraftField; label: string }[] = [
  { id: "service_use", label: "서비스 이용 현황" },
  { id: "satisfaction", label: "만족도" },
  { id: "condition_change", label: "상태 변화" },
  { id: "plan_review", label: "계획 변경 필요 여부" },
  { id: "overall_opinion", label: "종합의견 · 담당자 작성" },
];
const statusLabels: Record<RecordDraft["status"], string> = { draft: "초안", approved: "승인 완료" };
const seoulDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });
const maxSentenceLength = 2000;
type Action = "create" | "open" | "reload" | "save" | "approve" | "export" | "recover" | "refresh";
const progressLabels: Record<Action, string> = {
  create: "초안을 만들고 있어요…", open: "기록을 열고 있어요…", reload: "최신 버전을 불러오고 있어요…",
  save: "수정 내용을 저장하고 있어요…", approve: "기록을 승인하고 있어요…",
  export: "기록 파일을 내려받고 있어요…",
  recover: "서버의 최신 기록을 확인하고 있어요…",
  refresh: "최신 안부로 새 기록 초안을 만들고 있어요…",
};

function initialPeriod(sessions: SessionView[]): DraftPeriod {
  const latest = sessions.reduce((last, session) => {
    const end = session.ended_at ? Date.parse(session.ended_at) : NaN;
    return end > last ? end : last;
  }, 0);
  const periodEnd = seoulDate.format(latest || Date.now());
  const start = new Date(`${periodEnd}T00:00:00+09:00`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { period_start: seoulDate.format(start), period_end: periodEnd };
}

function sourceDate(ref: DraftEvidence): string {
  if (!matchesDraftQuote(ref)) return "";
  const day = new Date(`${ref.observed_on}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === ref.observed_on ? ref.observed_on : "";
}

function RecordChecklist({ record, edits, pending, onEdit }: {
  record: RecordDraft;
  edits: Record<string, string> | null;
  pending: boolean;
  onEdit: (id: string, text: string) => void;
}) {
  function renderSentence(sentence: DraftSentence, label: string, index: number) {
    return <div className="draft-sentence" key={sentence.id}>
      {edits === null
        ? <p className="draft-sentence-text">{sentence.text}</p>
        : <label>
          <span>{label} 문장 {index + 1}</span>
          <textarea value={edits[sentence.id] ?? sentence.text} rows={3} maxLength={maxSentenceLength}
            disabled={pending} onChange={(event) => onEdit(sentence.id, event.target.value)} />
        </label>}
      {sentence.edited && <small className="draft-edited">담당자 수정</small>}
      <RecordDraftEvidence refs={sentence.fact_refs} />
    </div>;
  }

  return <>
    <h3 className="record-checklist-title">기록 체크리스트</h3>
    <ul className="record-checklist" aria-label="기록 체크리스트">
      {fields.map(({ id, label }) => {
        const sentences = record.sentences.filter((sentence) => sentence.field === id);
        const needsCheck = sentences.some((sentence) => sentence.fact_refs.some((ref) => !matchesDraftQuote(ref)));
        const recorded = sentences.some(sentence => {
          const text = (edits?.[sentence.id] ?? sentence.text).trim();
          return text !== "" && text !== "미기록";
        });
        const status = recorded ? "기록됨" : "미기록";
        const entries = sentences.map((sentence, index) => {
          const dates = sentence.fact_refs.map(sourceDate);
          return { sentence, index, date: dates.reduce((newest, day) => day > newest ? day : newest, ""),
            allDated: dates.length > 0 && dates.every(Boolean) };
        });
        if (edits === null) entries.sort((a, b) => b.date.localeCompare(a.date));
        const [first, ...remaining] = entries;
        return <li className="record-checklist-row" key={id}>
          <div className="record-checklist-label">
            <h4>{label}</h4>
            <span className={recorded ? "record-field-status has-evidence" : "record-field-status"}>
              <span aria-hidden="true">{recorded ? "✓" : "–"}</span>{status}
            </span>
            {needsCheck && <small>근거 연결 확인 필요</small>}
          </div>
          <div className="record-checklist-content">
            {sentences.length === 0 && <p className="helper">미기록</p>}
            {edits === null && remaining.length > 0 && first.date && <small className="record-preview-date">
              {entries.every((entry) => entry.allDated) ? "최근 근거일" : "근거 날짜"} <time dateTime={first.date}>{first.date}</time>
            </small>}
            {first && renderSentence(first.sentence, label, first.index)}
            {remaining.length > 0 && (edits === null
              ? <details className="record-more">
                <summary>기록 {remaining.length}건 더 보기<span className="draft-disclosure-arrow" aria-hidden="true" /></summary>
                {remaining.map(({ sentence, index }) => renderSentence(sentence, label, index))}
              </details>
              : remaining.map(({ sentence, index }) => renderSentence(sentence, label, index)))}
          </div>
        </li>;
      })}
    </ul>
  </>;
}

export default function RecordDraftPanel({ clientId, sessions, domains }: {
  clientId: string; sessions: SessionView[]; domains: DomainSpec[];
}) {
  const [period, setPeriod] = useState(() => initialPeriod(sessions));
  const [drafts, setDrafts] = useState<RecordDraft[]>([]);
  const [active, setActive] = useState<RecordDraft | null>(null);
  const [edits, setEdits] = useState<Record<string, string> | null>(null);
  const [listing, setListing] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmApproval, setConfirmApproval] = useState(false);
  const [recovery, setRecovery] = useState(() => readDraftRecovery(clientId));
  const [recoveryIssue, setRecoveryIssue] = useState<string | null>(null);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [source, setSource] = useState<DraftSourceStatus | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceCheck, setSourceCheck] = useState(0);
  const [confirmRefresh, setConfirmRefresh] = useState(false);
  const [meetingDirty, setMeetingDirty] = useState(false);
  const changes = active?.sentences.flatMap(({ id, text }) => {
    const edited = edits?.[id]?.trim();
    return edited !== undefined && edited !== text ? [{ id, text: edited }] : [];
  }) ?? [];
  const dirty = changes.length > 0;
  const validEdits = changes.every(({ text }) => text.length > 0 && text.length <= maxSentenceLength);
  const pending = listing || busy !== null;
  const unfinished = Boolean(source?.pending_session_ids.length || source?.failed_session_ids.length);
  const sourceReady = source?.revision === active?.revision && source?.is_current && !unfinished;
  const sessionStamp = sessions.map((session) => `${session.id}:${session.extraction}:${JSON.stringify(session.facts)}`).join("|");

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setSource(null);
    setSourceError(null);
    void getDraftSourceStatus(active.id, controller.signal).then((status) => {
      if (!controller.signal.aborted) setSource(status);
    }).catch((reason) => {
      if (!controller.signal.aborted) setSourceError(apiErrorMessage(reason));
    });
    return () => controller.abort();
  }, [active?.id, active?.revision, sourceCheck, sessionStamp]);

  useEffect(() => {
    const check = () => setSourceCheck((value) => value + 1);
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, []);

  useEffect(() => {
    if (!dirty || !storageUnavailable) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, storageUnavailable]);

  useEffect(() => {
    const controller = new AbortController();
    setListing(true);
    setListError(null);
    void getClientDrafts(clientId, controller.signal).then((saved) => {
      if (!controller.signal.aborted) setDrafts(saved);
    }).catch((reason) => {
      if (!controller.signal.aborted) setListError(apiErrorMessage(reason));
    }).finally(() => {
      if (!controller.signal.aborted) setListing(false);
    });
    return () => controller.abort();
  }, [clientId, retry]);

  async function run(action: Exclude<Action, "export" | "recover">, request: () => Promise<RecordDraft>) {
    if (pending) return;
    setBusy(action);
    setError(null);
    setNotice("");
    setConfirmApproval(false);
    setConfirmRefresh(false);
    try {
      const record = await request();
      setActive(record);
      setDrafts((saved) => saved.some(({ id }) => id === record.id)
        ? saved.map((draft) => draft.id === record.id ? record : draft)
        : [record, ...saved]);
      if (action === "open") setPeriod({ period_start: record.period_start, period_end: record.period_end });
      if (action === "save" || action === "approve" || action === "reload") {
        setStorageUnavailable(!clearDraftRecovery(clientId, record.id, active?.revision));
      }
      setEdits(null);
      setConflict(false);
      setMeetingDirty(false);
      if (action === "save") setNotice("수정한 문장을 저장했어요.");
      if (action === "approve") setNotice("모니터링 기록을 승인했어요.");
      if (action === "refresh") setNotice("최신 안부로 새 초안을 열었어요. 기존 기록과 수정 내용은 이전 기록에 보관했어요.");
      if (action === "create" || action === "open" || action === "reload") setNotice("선택한 기록을 열었어요.");
    } catch (reason) {
      if ((action === "save" || action === "approve" || action === "refresh") && apiErrorStatus(reason) === 409) {
        setConflict(true);
        setSourceCheck((value) => value + 1);
      }
      setError(apiErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  function changeSentence(id: string, text: string) {
    if (!active || active.status !== "draft") return;
    const next = { ...edits, [id]: text };
    setEdits(next);
    const patch = Object.fromEntries(active.sentences
      .filter((sentence) => next[sentence.id] !== undefined && next[sentence.id].trim() !== sentence.text)
      .map((sentence) => [sentence.id, next[sentence.id]]));
    const saved = Object.keys(patch).length === 0
      ? clearDraftRecovery(clientId, active.id, active.revision)
      : saveDraftRecovery({ clientId, draftId: active.id, revision: active.revision, savedAt: Date.now(), edits: patch });
    setStorageUnavailable(!saved);
  }

  async function restoreEdits() {
    if (!recovery || pending) return;
    setBusy("recover");
    setError(null);
    setRecoveryIssue(null);
    try {
      const latest = await getDraft(recovery.draftId);
      if (latest.client_id !== clientId) throw new Error("대상자와 기록이 일치하지 않아요.");
      setActive(latest);
      setPeriod({ period_start: latest.period_start, period_end: latest.period_end });
      setDrafts((saved) => saved.some(({ id }) => id === latest.id)
        ? saved.map((record) => record.id === latest.id ? latest : record) : [latest, ...saved]);
      const ids = new Set(latest.sentences.map(({ id }) => id));
      if (latest.status !== "draft" || latest.revision !== recovery.revision
        || Object.keys(recovery.edits).some((id) => !ids.has(id))) {
        setRecoveryIssue(latest.status === "approved"
          ? "서버에서 승인된 기록이에요. 보관한 문장을 확인한 뒤 버릴 수 있어요."
          : "서버 기록이 변경됐어요. 아래 보관 문장과 최신 기록을 비교해 주세요.");
        return;
      }
      setEdits(recovery.edits);
      setRecovery(null);
      setConflict(false);
      setNotice("저장 전 수정 내용을 복원했어요. 확인한 뒤 수정 저장을 눌러 주세요.");
    } catch (reason) {
      setRecoveryIssue(apiErrorStatus(reason) === 404
        ? "서버에서 기록을 찾지 못했어요. 아래 보관 문장을 확인한 뒤 버릴 수 있어요."
        : apiErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  async function exportSavedDraft() {
    if (!active || pending || dirty || conflict) return;
    setBusy("export");
    setError(null);
    setNotice("");
    try {
      await downloadDraft(active);
    } catch (reason) {
      if (apiErrorStatus(reason) === 409) setConflict(true);
      setError(apiErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  function submitPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dirty || meetingDirty || recovery || period.period_start > period.period_end) return;
    void run("create", () => createDraft(clientId, period));
  }

  return <section className="monitoring-panel" aria-labelledby="draft-panel">
    <h2 id="draft-panel">모니터링 기록</h2>
    {recovery && <aside className="draft-recovery" aria-label="저장 전 수정 내용">
      <h3>저장하지 않은 수정 내용이 있어요</h3>
      <p>이 탭에 임시 보관한 문장이에요. 복원할 때 서버의 최신 버전을 확인해요.</p>
      {recoveryIssue && <>
        <p role="alert">{recoveryIssue}</p>
        <details><summary>보관한 문장 확인하기</summary>
          {Object.entries(recovery.edits).map(([id, value], index) => <label key={id}>
            보관한 문장 {index + 1}<textarea readOnly value={value} rows={3} />
          </label>)}
        </details>
      </>}
      <div className="draft-actions">
        <button type="button" className="secondary" disabled={pending} onClick={() => void restoreEdits()}>수정 내용 복원</button>
        <button type="button" className="secondary" disabled={pending} onClick={() => {
          if (clearDraftRecovery(clientId)) {
            setRecovery(null); setRecoveryIssue(null); setNotice("보관한 수정 내용을 버렸어요.");
          } else setRecoveryIssue("임시 보관함을 지우지 못했어요. 브라우저 저장 설정을 확인해 주세요.");
        }}>보관한 수정 버리기</button>
      </div>
    </aside>}
    {storageUnavailable && <p role="alert">브라우저에 임시 보관할 수 없어요. 화면을 떠나기 전에 수정 저장을 눌러 주세요.</p>}
    <form className="draft-period" onSubmit={submitPeriod}>
      <div>
        <label htmlFor="draft-start">시작일</label>
        <input id="draft-start" type="date" value={period.period_start} max={period.period_end || undefined} required
          disabled={pending} onChange={(event) => setPeriod({ ...period, period_start: event.target.value })} />
      </div>
      <div>
        <label htmlFor="draft-end">종료일</label>
        <input id="draft-end" type="date" value={period.period_end} min={period.period_start || undefined} required
          disabled={pending} onChange={(event) => setPeriod({ ...period, period_end: event.target.value })} />
      </div>
      <button type="submit" className="secondary" disabled={pending || dirty || meetingDirty || recovery !== null}>초안 만들기</button>
    </form>
    <div className="draft-history">
      <h3>저장된 기록</h3>
      {listing && <p role="status">저장된 기록을 불러오고 있어요…</p>}
      {listError && <>
        <p role="alert">{listError}</p>
        <button type="button" className="secondary" disabled={pending} onClick={() => setRetry((value) => value + 1)}>기록 목록 다시 불러오기</button>
      </>}
      {!listing && !listError && drafts.length === 0 && <p>아직 저장된 기록이 없어요.</p>}
      {drafts.length > 0 && <ul className="draft-list">
        {drafts.map((record) => <li key={record.id}>
          <button type="button" className="secondary" aria-pressed={active?.id === record.id} disabled={pending || dirty || meetingDirty || recovery !== null}
            onClick={() => void run("open", () => getDraft(record.id))}>
            <span>{record.period_start} ~ {record.period_end}</span>
            <span>기록 버전 {record.generation}</span>
            <span className={`badge draft-status-${record.status}`}>{statusLabels[record.status]}</span>
          </button>
        </li>)}
      </ul>}
    </div>
    {dirty && <p className="helper">수정 문장은 이 탭에 8시간 임시 보관해요. 문장을 저장하거나 편집을 취소한 뒤 다른 기간의 기록을 열 수 있어요.</p>}
    {busy && <p role="status">{progressLabels[busy]}</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {active && <article className="record-draft" aria-label={statusLabels[active.status]}>
      <div className="badge-list">
        <span className={`badge draft-status-${active.status}`}>{statusLabels[active.status]}</span>
        <span>{active.period_start} ~ {active.period_end}</span>
        <span>기록 버전 {active.generation}</span>
        {active.sentences.some(({ fact_refs }) => fact_refs.some(({ session_id }) => session_id.startsWith("demo-")))
          && <span className="badge">모의 데이터</span>}
      </div>
      <div className="draft-source" role="group" aria-label="안부 반영 상태">
        {source ? <p>{unfinished ? "아직 정리하지 못한 안부가 있어요. 담당자 화면에서 먼저 정리해 주세요."
          : source.is_current ? `현재 정리된 안부 ${source.ready_sessions}회의 내용을 반영한 기록이에요.`
          : "초안 작성 뒤 안부 내용이 달라졌거나, 이전 기록의 반영 범위를 확인해야 해요."}</p>
          : <p>{sourceError ?? "기록의 안부 반영 상태를 확인하고 있어요…"}</p>}
        <button type="button" className="secondary" disabled={pending} onClick={() => setSourceCheck((value) => value + 1)}>안부 반영 상태 확인</button>
        {source && !source.is_current && !unfinished && <button type="button" className="secondary"
          disabled={pending || dirty || meetingDirty || recovery !== null} onClick={() => setConfirmRefresh(true)}>최신 안부로 새 초안 만들기</button>}
        {confirmRefresh && <div>
          <p>기존 기록과 수정 내용은 이전 버전으로 보관됩니다. 새 초안은 최신 안부에서 다시 작성하므로 문장을 다시 검토해 주세요.</p>
          <button type="button" className="secondary" disabled={pending || dirty || meetingDirty || recovery !== null}
            onClick={() => void run("refresh", () => refreshDraft(active))}>새 기록 버전 만들기</button>
          <button type="button" className="secondary" disabled={pending} onClick={() => setConfirmRefresh(false)}>새 초안 만들기 취소</button>
        </div>}
      </div>
      {active.approved_at && <p>승인 시각 {formatStartTime(active.approved_at)}</p>}
      <RecordChecklist key={`checklist-${active.id}-${active.revision}`} record={active} edits={edits} pending={pending} onEdit={changeSentence} />
      {active.inferences.length > 0 && <aside className="draft-field draft-inferences">
        <h3>추정 내용</h3>
        <ul>{active.inferences.map((inference, index) => <li key={index}>
          <p>{inference.text}</p><RecordDraftEvidence refs={inference.fact_refs} />
        </li>)}</ul>
      </aside>}
      {active.followups.length > 0 && <div className="draft-field">
        <h3>다음 안부에서 확인할 질문</h3>
        <ul>{active.followups.map((followup, index) => <li key={`${followup.domain}-${index}`}>
          <strong>{domains.find(({ id }) => id === followup.domain)?.label ?? followup.domain}</strong> {followup.question}
        </li>)}</ul>
      </div>}
      <div className="draft-actions">
        <button type="button" className="secondary" disabled={pending || dirty || conflict || recovery !== null}
          onClick={() => void exportSavedDraft()}>
          {active.status === "draft" ? "기록 초안 내려받기" : "승인 기록 내려받기"}
        </button>
        {conflict && <button type="button" className="secondary" disabled={pending} onClick={() => void run("reload", () => getDraft(active.id))}>
          {dirty ? "수정 취소하고 최신 버전 불러오기" : "최신 버전 불러오기"}
        </button>}
        {active.status === "draft" && (edits !== null ? <>
          {!validEdits && <p className="helper">문장마다 1~2,000자를 적어 주세요.</p>}
          <button type="button" className="secondary" disabled={pending || conflict || !dirty || !validEdits}
            onClick={() => void run("save", () => saveDraft(active.id, active.revision, changes))}>수정 저장</button>
          <button type="button" className="secondary" disabled={pending} onClick={() => {
            setEdits(null); setStorageUnavailable(!clearDraftRecovery(clientId, active.id, active.revision));
            if (!conflict) setError(null);
          }}>편집 취소</button>
        </> : confirmApproval ? <>
          <p>승인한 기록은 더 이상 수정할 수 없어요.</p>
          <button type="button" className="secondary" disabled={pending || conflict || meetingDirty || !sourceReady}
            onClick={() => void run("approve", () => approveDraft(active.id, active.revision))}>기록 승인</button>
          <button type="button" className="secondary" disabled={pending} onClick={() => setConfirmApproval(false)}>승인 취소</button>
        </> : <>
          <button type="button" className="secondary" disabled={pending || conflict || meetingDirty || recovery !== null || active.sentences.length === 0}
            onClick={() => { setError(null); setNotice(""); setEdits({}); }}>문장 편집</button>
          <button type="button" className="secondary" disabled={pending || conflict || meetingDirty || recovery !== null || !sourceReady}
            onClick={() => setConfirmApproval(true)}>승인하기</button>
        </>)}
      </div>
      <MeetingDraftPanel key={`${active.id}-${active.revision}`} record={active}
        disabled={pending || dirty || conflict || recovery !== null} onDirtyChange={setMeetingDirty} onConflict={() => setConflict(true)} />
    </article>}
  </section>;
}
