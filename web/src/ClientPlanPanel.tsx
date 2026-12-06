import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { apiErrorMessage, apiErrorStatus, createClient, getClientPlan, saveClientPlan } from "./api";
import type { DomainSpec, SupportPlan } from "./api";
import { Icon } from "./icons";
import "./client-plan.css";
import "./client-actions.css";

const weekdays = [
  ["monday", "월"], ["tuesday", "화"], ["wednesday", "수"], ["thursday", "목"],
  ["friday", "금"], ["saturday", "토"], ["sunday", "일"],
] as const;
const serviceKinds = ["식사 배달", "방문 요양", "이동 지원", "방문 운동", "안부 확인", "정서 지원", "가사 지원"];

function emptyPlan(): SupportPlan {
  return {
    client: { id: "", alias: "", age_band: "", living: "", baseline_adl: {} },
    goals: [""], services: [], medications: [], focus_domains: [], checkin_weekdays: [],
  };
}
function normalized(plan: SupportPlan): SupportPlan {
  return {
    ...plan,
    client: { ...plan.client, alias: plan.client.alias.trim(), age_band: plan.client.age_band.trim(), living: plan.client.living.trim() },
    goals: plan.goals.map((goal) => goal.trim()).filter(Boolean),
    services: plan.services.map((service) => ({ ...service, kind: service.kind.trim(), provider: service.provider.trim() })),
    medications: plan.medications.map((medication) => ({ name: medication.name.trim(), schedule: medication.schedule.trim() })),
  };
}

export default function ClientPlanPanel({ clientId, domains, onSaved, dialogMode, onDismiss }: {
  clientId: string | null;
  domains: DomainSpec[];
  onSaved: (plan: SupportPlan, created: boolean) => void;
  dialogMode?: "new" | "edit";
  onDismiss?: () => void;
}) {
  const [form, setForm] = useState<SupportPlan | null>(() => dialogMode === "new" ? emptyPlan() : null);
  const [base, setBase] = useState<SupportPlan | null>(form);
  const [revision, setRevision] = useState<number | null>(null);
  const [creating, setCreating] = useState(dialogMode === "new");
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [discardAction, setDiscardAction] = useState<"close" | "new" | "load" | null>(null);
  const controller = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const discardPrompt = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const dirty = form !== null && JSON.stringify(form) !== JSON.stringify(base);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (discardAction) discardPrompt.current?.focus(); }, [discardAction]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    if (dirty) window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const load = useCallback(async () => {
    if (!clientId) return;
    const request = new AbortController();
    controller.current?.abort();
    controller.current = request;
    setBusy("load"); setError(null); setNotice(""); setDiscardAction(null);
    try {
      const latest = await getClientPlan(clientId, request.signal);
      if (request.signal.aborted) return;
      setForm(latest.plan); setBase(latest.plan); setRevision(latest.revision); setCreating(false); setConflict(false);
    } catch (cause) {
      if (!request.signal.aborted) setError(apiErrorMessage(cause));
    } finally {
      if (!request.signal.aborted) setBusy(null);
    }
  }, [clientId]);
  useEffect(() => {
    if (!dialogMode) return;
    const element = dialog.current;
    element?.showModal();
    if (dialogMode === "edit") void load();
    return () => { element?.close(); };
  }, [dialogMode, load]);
  function beginNew() {
    const blank = emptyPlan();
    setForm(blank); setBase(blank); setRevision(null); setCreating(true);
    setError(null); setNotice(""); setConflict(false); setDiscardAction(null);
  }
  function close() {
    if (dialogMode) {
      dialog.current?.close();
      onDismiss?.();
      return;
    }
    setForm(null); setBase(null); setRevision(null); setCreating(false); setConflict(false);
    setError(null); setDiscardAction(null);
  }
  function requestAction(action: "close" | "new" | "load") {
    if (dirty) {
      if (!discardAction && document.activeElement instanceof HTMLElement) returnFocus.current = document.activeElement;
      setDiscardAction(action);
      return;
    }
    if (action === "close") close();
    else if (action === "new") beginNew();
    else void load();
  }
  function discard() {
    if (discardAction === "close") close();
    else if (discardAction === "new") beginNew();
    else if (discardAction === "load") void load();
  }
  function update(patch: Partial<SupportPlan>) {
    setForm((current) => current ? { ...current, ...patch } : current);
    setNotice("");
  }
  function updateClient(patch: Partial<SupportPlan["client"]>) {
    if (form) update({ client: { ...form.client, ...patch } });
  }
  function toggle(field: "focus_domains" | "checkin_weekdays", value: string) {
    if (!form) return;
    const current = form[field];
    update({ [field]: current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value] });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form || busy || conflict) return;
    const candidate = normalized(form);
    if (!candidate.goals.length || candidate.goals.length > 20 || candidate.goals.some((goal) => goal.length > 500)) {
      setError("돌봄 목표를 1~20개, 각 500자 이내로 적어 주세요.");
      return;
    }
    setBusy("save"); setError(null); setNotice(""); setDiscardAction(null);
    try {
      const saved = creating
        ? await createClient(candidate)
        : await saveClientPlan(candidate.client.id, revision!, candidate);
      const wasNew = creating;
      setForm(saved.plan); setBase(saved.plan); setRevision(saved.revision); setCreating(false); setConflict(false);
      setNotice(wasNew ? "모의 대상자와 지원계획을 등록했어요." : "지원계획을 저장했어요. 다음 안부부터 변경한 계획을 사용해요.");
      onSaved(saved.plan, wasNew);
    } catch (cause) {
      if (apiErrorStatus(cause) === 409 && !creating) setConflict(true);
      setError(apiErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  const content = <>
    {dialogMode ? <header className="client-dialog-head">
      <h2 id={titleId}>{dialogMode === "new" ? "새 모의 대상자 등록" : "지원계획 수정"}</h2>
      <button className="client-dialog-close" type="button" disabled={busy === "save"} aria-label="닫기"
        onClick={() => requestAction("close")}><Icon name="close" size={18} /></button>
    </header> : <h2>대상자·지원계획 관리</h2>}
    <p className="helper">모의 시연용이에요. 실제 이름, 주소, 연락처 등 개인정보를 입력하지 마세요.</p>
    {!dialogMode && <div className="client-plan-actions">
      <button type="button" className="secondary" disabled={busy !== null} onClick={() => requestAction("new")}>새 모의 대상자 등록</button>
      {clientId && <button type="button" className="secondary" disabled={busy !== null} onClick={() => requestAction("load")}>현재 대상자 지원계획 수정</button>}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {dialogMode === "edit" && error && !form && <button className="secondary" type="button" disabled={busy !== null} onClick={() => void load()}>최신 계획 다시 불러오기</button>}
    {busy && <p role="status">{busy === "load" ? "최신 계획을 불러오고 있어요…" : "계획을 저장하고 있어요…"}</p>}
    {discardAction && <div className="client-plan-confirm" role="group" aria-label="입력 내용 버리기 확인" tabIndex={-1} ref={discardPrompt}>
      <p>저장하지 않은 입력이 있어요. 내용을 버리고 계속할까요?</p>
      <div className="client-plan-actions">
        <button className="secondary" type="button" onClick={discard}>입력 버리고 계속</button>
        <button className="secondary" type="button" onClick={() => { setDiscardAction(null); returnFocus.current?.focus(); }}>계속 편집</button>
      </div>
    </div>}
    {form && <form onSubmit={(event) => void save(event)}>
      {(!dialogMode || !creating) && <h3>{creating ? "새 모의 대상자" : `${form.client.alias} 지원계획 · 버전 ${revision}`}</h3>}
      {conflict && <div className="client-plan-confirm">
        <p role="alert">서버에 더 최신 계획이 있어요. 입력은 그대로 보관했어요. 내용을 따로 확인한 뒤 최신 계획을 다시 불러와 주세요.</p>
        <button type="button" className="secondary" disabled={busy !== null} onClick={() => requestAction("load")}>최신 계획 다시 불러오기</button>
      </div>}
      <fieldset disabled={busy !== null}>
        <legend>모의 대상자 정보</legend>
        <div className="client-plan-grid">
          <label>대상자 ID{creating ? " (영문·숫자·_·-)" : " (변경 불가)"}<input required maxLength={64} pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}"} readOnly={!creating} value={form.client.id} onChange={(event) => updateClient({ id: event.target.value })} autoComplete="off" /></label>
          <label>모의 이름<input required maxLength={80} value={form.client.alias} onChange={(event) => updateClient({ alias: event.target.value })} autoComplete="off" /></label>
          <label>연령대<input required maxLength={40} placeholder="예: 80대 초반 (가상)" value={form.client.age_band} onChange={(event) => updateClient({ age_band: event.target.value })} /></label>
          <label>거주 형태<input required maxLength={120} placeholder="예: 혼자 거주 (가상)" value={form.client.living} onChange={(event) => updateClient({ living: event.target.value })} autoComplete="off" /></label>
        </div>
      </fieldset>
      <fieldset disabled={busy !== null}>
        <legend>돌봄 목표</legend>
        <label>목표를 한 줄에 하나씩 적어 주세요 (최대 20개)<textarea required rows={4} maxLength={10020} value={form.goals.join("\n")} onChange={(event) => update({ goals: event.target.value.split("\n") })} /></label>
      </fieldset>
      <fieldset disabled={busy !== null}>
        <legend>연계 서비스</legend>
        <datalist id="client-plan-service-kinds">{serviceKinds.map((kind) => <option key={kind} value={kind} />)}</datalist>
        {form.services.length === 0 && <p>등록된 연계 서비스가 없어요.</p>}
        {form.services.map((service, index) => <div className="client-plan-row" key={index}>
          <label>서비스 {index + 1} 종류<input list="client-plan-service-kinds" required maxLength={80} value={service.kind} onChange={(event) => update({ services: form.services.map((entry, i) => i === index ? { ...entry, kind: event.target.value } : entry) })} /></label>
          <label>서비스 {index + 1} 모의 기관<input required maxLength={120} value={service.provider} onChange={(event) => update({ services: form.services.map((entry, i) => i === index ? { ...entry, provider: event.target.value } : entry) })} /></label>
          <label>서비스 {index + 1} 주 횟수<input type="number" required min={0} max={21} step={1} value={Number.isFinite(service.per_week) ? service.per_week : ""} onChange={(event) => update({ services: form.services.map((entry, i) => i === index ? { ...entry, per_week: event.target.value === "" ? Number.NaN : Number(event.target.value) } : entry) })} /></label>
          <button type="button" className="secondary" onClick={() => update({ services: form.services.filter((_, i) => i !== index) })} aria-label={`서비스 ${index + 1} 삭제`}>이 항목 빼기</button>
        </div>)}
        <button type="button" className="secondary" disabled={form.services.length >= 20} onClick={() => update({ services: [...form.services, { kind: "", provider: "", per_week: 1 }] })}>서비스 추가</button>
      </fieldset>
      <fieldset disabled={busy !== null}>
        <legend>복약 일정</legend>
        {form.medications.length === 0 && <p>등록된 복약 일정이 없어요.</p>}
        {form.medications.map((medication, index) => <div className="client-plan-row client-plan-medication" key={index}>
          <label>복약 {index + 1} 모의 약 이름<input required maxLength={80} value={medication.name} onChange={(event) => update({ medications: form.medications.map((entry, i) => i === index ? { ...entry, name: event.target.value } : entry) })} /></label>
          <label>복약 {index + 1} 일정<input required maxLength={300} placeholder="예: 아침 식후 1회" value={medication.schedule} onChange={(event) => update({ medications: form.medications.map((entry, i) => i === index ? { ...entry, schedule: event.target.value } : entry) })} /></label>
          <button type="button" className="secondary" onClick={() => update({ medications: form.medications.filter((_, i) => i !== index) })} aria-label={`복약 일정 ${index + 1} 삭제`}>이 항목 빼기</button>
        </div>)}
        <button type="button" className="secondary" disabled={form.medications.length >= 20} onClick={() => update({ medications: [...form.medications, { name: "", schedule: "" }] })}>복약 일정 추가</button>
      </fieldset>
      <fieldset disabled={busy !== null}>
        <legend>중점 영역</legend>
        <p className="helper">선택한 영역을 먼저 확인해요. 다른 기본 안부 항목도 이어서 확인해요.</p>
        <div className="client-plan-choices">{domains.map((domain) => <label key={domain.id}><input type="checkbox" checked={form.focus_domains.includes(domain.id)} onChange={() => toggle("focus_domains", domain.id)} />{domain.label}</label>)}</div>
      </fieldset>
      <fieldset disabled={busy !== null}>
        <legend>안부 예정 요일</legend>
        <div className="client-plan-choices">{weekdays.map(([id, label]) => <label key={id}><input type="checkbox" checked={form.checkin_weekdays.includes(id)} onChange={() => toggle("checkin_weekdays", id)} />{label}요일</label>)}</div>
        <p className="helper">요일을 비우면 예정 목록에 표시하지 않아요. 자동 전화나 알림을 보내지는 않아요.</p>
      </fieldset>
      <div className="client-plan-actions client-plan-footer">
        <button type="submit" className="secondary" disabled={busy !== null || conflict || !dirty}>{creating ? "모의 대상자 등록하기" : "계획 저장하기"}</button>
        <button type="button" className="secondary" disabled={busy !== null} onClick={() => requestAction("close")}>편집 닫기</button>
      </div>
    </form>}
  </>;
  return dialogMode
    ? <dialog ref={dialog} className="client-action-section client-plan-editor client-plan-dialog" aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); if (busy !== "save") requestAction("close"); }}>{content}</dialog>
    : <section className="client-action-section client-plan-editor" aria-label="대상자와 지원계획 관리">{content}</section>;
}
