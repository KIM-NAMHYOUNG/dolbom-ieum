import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { answerSaver } from "./answerSaver";
import { apiErrorMessage, getClients } from "./api";
import type { SessionState, SupportPlan } from "./api";
import { answerVisit, finishVisit, getVisit, reportVisitEmergency, startVisit } from "./care-api";
import type { Notice, Visit } from "./care-api";
import { Icon } from "./icons";
import { emergencyHotlines } from "./presentation";
import { recordsLink, visitLink } from "./route";
import "./care-tools.css";

const reports = [
  { category: "physical", label: "몸이 위급해요" },
  { category: "self_harm_attempt", label: "스스로 해치려고 해요" },
  { category: "self_harm", label: "죽고 싶다고 하세요" },
  { category: "abuse", label: "학대가 의심돼요" },
];
const noticeKey = ({ index, category, certain }: Notice) => `${index} ${category} ${certain}`;
const urgency = ({ certain, hotline }: Notice) => !certain ? 0 : hotline === "119" ? 2 : 1;
const byUrgency = (notices: Notice[]) => [...notices].sort((a, b) => urgency(b) - urgency(a));

function StartForm({ plans, initialClientId }: { plans: SupportPlan[]; initialClientId: string | null }) {
  const [clientId, setClientId] = useState(initialClientId ?? plans[0]?.client.id ?? "");
  const [interviewer, setInterviewer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function start(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const visit = await startVisit(clientId, interviewer);
      window.location.hash = visitLink({ sessionId: visit.session.id });
    } catch (reason) {
      setError(apiErrorMessage(reason));
      setBusy(false);
    }
  }
  return <form className="ct-card ct-start" onSubmit={event => void start(event)}>
    <label>대상자
      <select value={clientId} onChange={event => setClientId(event.target.value)}>
        {plans.map(({ client }) => <option key={client.id} value={client.id}>{client.alias}</option>)}
      </select>
    </label>
    <label>면담하는 분
      <input value={interviewer} maxLength={40} required placeholder="이름 또는 소속" onChange={event => setInterviewer(event.target.value)}/>
    </label>
    <button className="ct-primary" disabled={busy || !clientId || !interviewer.trim()}>{busy ? "여는 중…" : "면담 시작"}</button>
    <p className="ct-muted">오늘 시작해 마치지 않은 면담이 있으면 이어서 엽니다.</p>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function EmergencyNotice({ notice, busy, onConfirm, onClose }: {
  notice: Notice; busy: boolean; onConfirm: () => void; onClose: () => void;
}) {
  if (notice.certain) return <div className="ct-emergency" data-certain role="alert">
    <strong>지금 {notice.hotline}에 전화해 주세요</strong>
    <p>{notice.label} 상황으로 담당자에게 긴급 알림을 남겼습니다. 전화는 자동으로 걸리지 않습니다.</p>
    <button type="button" className="ct-secondary" onClick={onClose}>알림 접기</button>
  </div>;
  return <div className="ct-emergency" role="alert">
    <strong>이렇게 한 번 더 여쭤봐 주세요</strong>
    <p>“{notice.confirm}”</p>
    <button type="button" className="ct-danger" disabled={busy} onClick={onConfirm}>네, 위급해요</button>
    <button type="button" className="ct-secondary" disabled={busy} onClick={onClose}>아니에요</button>
  </div>;
}

function Checklist({ visit, alias, onFinish }: { visit: Visit; alias: string; onFinish: (state: SessionState) => void }) {
  const sessionId = visit.session.id;
  // Waiting notices, calls to 119 first. One shows at a time, so none covers another.
  const notices = useRef(byUrgency(visit.waiting));
  const closed = useRef(new Set<string>());
  const [answers, setAnswers] = useState(() => visit.items.map(({ answer }) => ({ draft: answer, saved: answer, saving: false, failure: null as unknown })));
  const [savers] = useState(() => visit.items.map(({ index, answer }) => answerSaver({
    saved: answer,
    send: async text => {
      const { emergency } = await answerVisit(sessionId, index, text);
      const notice = emergency && { ...emergency, index };
      if (notice && !closed.current.has(noticeKey(notice))) raise(notice);
    },
    onChange: state => setAnswers(current => current.map((value, i) => i === index ? state : value)),
  })));
  const [notice, setNotice] = useState<Notice | undefined>(() => byUrgency(visit.waiting)[0]);
  const [reporting, setReporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const answered = answers.filter(({ saved }) => saved).length;

  useEffect(() => {
    const flush = () => savers.forEach(saver => saver.flush());
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
      flush();
    };
  }, [savers]);

  function show(next: Notice[]) {
    notices.current = byUrgency(next);
    setNotice(notices.current[0]);
  }
  function raise(next: Notice) {
    show([...notices.current.filter(entry => noticeKey(entry) !== noticeKey(next)), next]);
  }
  function close(read: Notice) {
    closed.current.add(noticeKey(read));
    setError("");
    show(notices.current.filter(entry => noticeKey(entry) !== noticeKey(read)));
  }
  async function report(category: string, checked?: Notice) {
    const index = checked?.index ?? null;
    setBusy(true);
    setError("");
    try {
      const { emergency } = await reportVisitEmergency(sessionId, category, index);
      if (checked) close(checked);
      if (emergency) raise({ ...emergency, index });
      setReporting(false);
    } catch (reason) {
      setError(`${apiErrorMessage(reason)} 급하면 먼저 119에 전화해 주세요.`);
    } finally {
      setBusy(false);
    }
  }
  async function finish() {
    setBusy(true);
    setError("");
    try {
      const results = await Promise.all(savers.map(saver => saver.save()));
      if (!results.every(Boolean)) setError("저장하지 못한 답이 있습니다. 확인한 뒤 다시 마쳐 주세요.");
      else if (notices.current.length) setError("위 응급 안내를 먼저 확인하고 닫아 주세요. 그다음 다시 마쳐 주세요.");
      else onFinish((await finishVisit(sessionId)).state);
    } catch (reason) {
      setError(apiErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="ct-sticky">
      <p><strong>{alias}</strong> <span className="ct-muted">면담 {visit.session.interviewer} · {visit.items.length}개 중 {answered}개 적음</span></p>
      <button type="button" className="ct-danger" aria-expanded={reporting} onClick={() => setReporting(open => !open)}>응급 상황</button>
      {reporting && <div className="ct-reports" role="group" aria-label="응급 상황 종류">
        {reports.map(({ category, label }) => <button type="button" key={category} disabled={busy}
          onClick={() => void report(category)}>{label}<small>{emergencyHotlines[category]}</small></button>)}
      </div>}
      {notice && <EmergencyNotice notice={notice} busy={busy} onClose={() => close(notice)}
        onConfirm={() => void report(notice.category, notice)}/>}
      {error && <p role="alert">{error}</p>}
    </div>
    <ol className="ct-questions">{visit.items.map(({ index, label, question }) => {
      const { draft, saved, saving, failure } = answers[index];
      return <li className="ct-card" key={index} data-done={Boolean(saved) || undefined}>
        <label htmlFor={`visit-${index}`}><small>{label}</small>{question}</label>
        <textarea id={`visit-${index}`} rows={2} maxLength={500} placeholder="하신 말씀을 그대로 적어 주세요" value={draft} readOnly={busy}
          onChange={event => savers[index].type(event.target.value)} onBlur={() => void savers[index].save()}/>
        <p className="ct-save" role="status">{saving ? "저장 중…"
          : failure ? <>{apiErrorMessage(failure)} <button type="button" onClick={() => void savers[index].save()}>다시 저장</button></>
          : draft.trim() !== saved ? "아직 저장 전" : saved && <><Icon name="check" size={14}/>저장됨</>}</p>
      </li>;
    })}</ol>
    <button type="button" className="ct-primary" disabled={busy} onClick={() => void finish()}>{busy ? "처리 중…" : "면담 마치기"}</button>
  </>;
}

export default function VisitPage({ clientId, sessionId }: { clientId: string | null; sessionId: string | null }) {
  const [plans, setPlans] = useState<SupportPlan[] | null>(null);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [ended, setEnded] = useState<SessionState | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    Promise.all([getClients(controller.signal), sessionId ? getVisit(sessionId, controller.signal) : null]).then(([clients, current]) => {
      if (controller.signal.aborted) return;
      setPlans(clients);
      setVisit(current);
      setEnded(current && current.session.state !== "in_progress" ? current.session.state : null);
    }).catch(reason => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); });
    return () => controller.abort();
  }, [sessionId, attempt]);
  useEffect(() => {
    const previous = document.title;
    document.title = "대면 면담 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);
  const client = plans?.find(plan => plan.client.id === visit?.session.client_id)?.client;

  function content() {
    if (error) return <div className="ct-card"><p role="alert">{error}</p>
      <button type="button" className="ct-secondary" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button></div>;
    if (!plans || (sessionId && visit?.session.id !== sessionId)) return <p role="status">불러오는 중입니다.</p>;
    if (!sessionId || !visit) return plans.length
      ? <StartForm plans={plans} initialClientId={clientId}/> : <p className="ct-card">등록된 대상자가 없습니다.</p>;
    if (!ended) return <Checklist key={visit.session.id} visit={visit} alias={client?.alias ?? "대상자"} onFinish={setEnded}/>;
    return <div className="ct-card" role="status">
      <h2>{ended === "stopped" ? "적은 답 없이 면담을 마쳤습니다" : "면담을 마쳤습니다"}</h2>
      {ended !== "stopped" && <p>적은 내용은 담당자의 면담 기록에 검토 대기로 올라갔습니다.</p>}
      <div className="ct-actions">
        {ended !== "stopped" && <a className="ct-primary" href={recordsLink({ sessionId: visit.session.id })}>면담 기록 보기</a>}
        <a className="ct-secondary" href={visitLink()}>새 면담</a>
      </div>
    </div>;
  }
  return <main className="care-tool ct-visit">
    <header><h1>대면 면담</h1>
      <p className="ct-muted">AI 통화가 불편한 분께 봉사자나 안내원이 직접 여쭙고 적는 화면입니다.</p></header>
    {content()}
  </main>;
}
