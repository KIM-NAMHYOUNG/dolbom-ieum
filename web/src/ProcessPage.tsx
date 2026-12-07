import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { apiErrorMessage } from "./api";
import { getCareProcess, getWelfareRequests, handleWelfareRequest, saveCareDates } from "./care-api";
import type { CareProcess, CareRow, WelfareOffer } from "./care-api";
import { dueStatus } from "./careProgress";
import { Icon } from "./icons";
import { clientsLink, recordsLink } from "./route";
import "./care-tools.css";

const shortDay = (day: string) => `${Number(day.slice(5, 7))}.${Number(day.slice(8))}`;

function DatesForm({ row, process, onSaved, onClose }: {
  row: CareRow; process: CareProcess; onSaved: (next: CareProcess) => void; onClose: () => void;
}) {
  const [dates, setDates] = useState(row.dates);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onSaved(await saveCareDates(row.client_id, Object.fromEntries(Object.entries(dates).filter(([, day]) => day))));
    } catch (reason) {
      setError(apiErrorMessage(reason));
      setBusy(false);
    }
  }
  return <form className="ct-dates" onSubmit={event => void save(event)}>
    {process.steps.map(step => <label key={step.id}>{step.label}
      <input type="date" max={process.today} value={dates[step.id] ?? ""}
        onChange={event => setDates(current => ({ ...current, [step.id]: event.target.value }))}/></label>)}
    <div className="ct-actions">
      <button className="ct-primary" disabled={busy}>{busy ? "저장 중…" : "날짜 저장"}</button>
      <button type="button" className="ct-secondary" disabled={busy} onClick={onClose}>취소</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function ClientProgress({ row, process, onSaved }: { row: CareRow; process: CareProcess; onSaved: (next: CareProcess) => void }) {
  const [editing, setEditing] = useState(false);
  const status = dueStatus({ row, today: process.today });
  const next = process.steps.find(step => step.id === row.next);
  return <li className="ct-card" data-late={status.late || undefined}>
    <div className="ct-row-head">
      <h3><a href={clientsLink(row.client_id)}>{row.alias}</a></h3>
      {row.sample && <span className="ct-chip">가상 날짜</span>}
      <p>다음 <strong>{next?.label ?? "모니터링"}</strong>{next && <span className="ct-muted"> {next.owner}</span>}</p>
      <span className="ct-chip" data-late={status.late || undefined}>{row.due && `${shortDay(row.due)}까지 · `}{status.text}</span>
      <button type="button" className="ct-secondary" aria-expanded={editing} onClick={() => setEditing(open => !open)}>날짜 적기</button>
    </div>
    <ol className="ct-steps">
      {process.steps.map(step => <li key={step.id} data-done={Boolean(row.dates[step.id]) || undefined} data-next={step.id === row.next || undefined}>
        <span>{step.label}</span><small>{row.dates[step.id] ? shortDay(row.dates[step.id]) : "–"}</small></li>)}
      <li data-done={Boolean(row.monitored) || undefined} data-next={row.next === "monitoring" || undefined}>
        <span>모니터링</span><small>{row.monitored ? shortDay(row.monitored) : "–"}</small></li>
    </ol>
    {editing && <DatesForm row={row} process={process} onClose={() => setEditing(false)}
      onSaved={value => { setEditing(false); onSaved(value); }}/>}
  </li>;
}

function Request({ offer, alias, onHandled }: { offer: WelfareOffer; alias: string; onHandled: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function handle() {
    setBusy(true);
    setError("");
    try {
      await handleWelfareRequest(offer.session_id);
      onHandled();
    } catch (reason) {
      setError(apiErrorMessage(reason));
      setBusy(false);
    }
  }
  return <li className="ct-card">
    <div className="ct-row-head">
      <h3>{alias}</h3><strong>{offer.tip?.name ?? "복지 안내"}</strong>
      {offer.answer === "unclear" && <span className="ct-chip">뜻 확인 필요</span>}
      <a className="ct-secondary" href={recordsLink({ sessionId: offer.session_id, clientId: offer.client_id })}>면담 보기</a>
      <button type="button" className="ct-primary" disabled={busy} onClick={() => void handle()}>{busy ? "저장 중…" : "처리 완료"}</button>
    </div>
    <p>“{offer.reply}”</p>
    {offer.tip && <p className="ct-muted">대상 {offer.tip.who} · 비용 {offer.tip.cost} · 문의 {offer.tip.contact}</p>}
    {error && <p role="alert">{error}</p>}
  </li>;
}

export default function ProcessPage() {
  const [process, setProcess] = useState<CareProcess | null>(null);
  const [offers, setOffers] = useState<WelfareOffer[]>([]);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    Promise.all([getCareProcess(controller.signal), getWelfareRequests(controller.signal)]).then(([next, requests]) => {
      if (controller.signal.aborted) return;
      setProcess(next);
      setOffers(requests);
    }).catch(reason => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    const previous = document.title;
    document.title = "돌봄 과정 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);
  // Late clients first, then the nearest due date. Those without a limit come last.
  const rows = [...process?.rows ?? []].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  const late = process ? rows.filter(row => dueStatus({ row, today: process.today }).late).length : 0;

  return <main className="care-tool">
    <header><h1>돌봄 과정</h1>
      <p className="ct-muted">신청부터 모니터링까지 어디에서 멈춰 있는지 봅니다.</p></header>
    {error && <div className="ct-card"><p role="alert">{error}</p>
      <button type="button" className="ct-secondary" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button></div>}
    {!process && !error && <p role="status">불러오는 중입니다.</p>}
    {process && <>
      <dl className="ct-counts">
        <div><dt>대상자</dt><dd>{rows.length}명</dd></div>
        <div data-late={late > 0 || undefined}><dt>기한 지남</dt><dd>{late}명</dd></div>
        <div><dt>복지 문의</dt><dd>{offers.length}건</dd></div>
      </dl>
      {offers.length > 0 && <section aria-labelledby="ct-requests"><h2 id="ct-requests">알아봐 달라고 하신 복지</h2>
        <ul>{offers.map(offer => <Request key={offer.session_id} offer={offer}
          alias={rows.find(row => row.client_id === offer.client_id)?.alias ?? "대상자"}
          onHandled={() => setOffers(current => current.filter(entry => entry.session_id !== offer.session_id))}/>)}</ul></section>}
      <section aria-labelledby="ct-clients"><h2 id="ct-clients">대상자별 진행</h2>
        <ul>{rows.map(row => <ClientProgress key={row.client_id} row={row} process={process} onSaved={setProcess}/>)}</ul></section>
      <p className="ct-muted ct-source"><Icon name="book" size={14}/>기한은 2026년 통합돌봄 사업 안내를 따릅니다.
        {process.steps.filter(step => step.page).map(step => ` ${step.label} ${step.page}쪽`).join(",")}, 모니터링 81쪽.
        주말만 빼고 셉니다. 공휴일은 빼지 않아 실제 기한보다 이르게 나올 수 있습니다.
        모니터링은 승인한 면담 날짜부터 3개월입니다.</p>
    </>}
  </main>;
}
