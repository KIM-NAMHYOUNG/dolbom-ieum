import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiErrorMessage, getClients, getDomains, type DomainSpec, type SupportPlan } from "./api";
import { detailWhen, isRecord, reviewCell } from "./callInbox";
import CallHistoryPanel from "./CallHistoryPanel";
import ClientPicker, { normalizeClientSearch } from "./ClientPicker";
import ClientPlanPanel from "./ClientPlanPanel";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import { callsLink, clientsLink, recordsLink } from "./route";
import "./client-directory.css";

type Directory = { plans: SupportPlan[]; domains: DomainSpec[] };
const weekdays = { monday: "월", tuesday: "화", wednesday: "수", thursday: "목", friday: "금", saturday: "토", sunday: "일" };

function matchesClient(option: { id: string; label: string }, text: string) {
  const needle = normalizeClientSearch(text);
  return [option.label, option.id].some(value => normalizeClientSearch(value).includes(needle));
}

function checkinDays(days: string[]) {
  return Object.entries(weekdays).filter(([key]) => days.includes(key)).map(([, day]) => day).join("·");
}

function PlanSummary({ plan, domains }: { plan: SupportPlan; domains: DomainSpec[] }) {
  const focus = plan.focus_domains.map(id => domains.find(domain => domain.id === id)?.label ?? id);
  const activities = Object.entries(plan.client.baseline_adl);
  return <section className="cd-plan" aria-labelledby="cd-support">
    <h3 id="cd-support">지원계획</h3>
    <dl className="cd-fields">
      <div><dt>돌봄 목표</dt><dd>{plan.goals.length
        ? <ul className="cd-goals">{plan.goals.map((goal, i) => <li key={i}>{goal}</li>)}</ul> : "등록된 목표 없음"}</dd></div>
      <div><dt>중점 영역</dt><dd>{focus.join(" · ") || "등록된 영역 없음"}</dd></div>
      <div><dt>안부 요일</dt><dd>{checkinDays(plan.checkin_weekdays) || "미지정"}</dd></div>
      <div><dt>연계 서비스</dt><dd>{plan.services.length
        ? <ul>{plan.services.map((service, i) => <li key={i}><strong>{service.kind}</strong> 주 {service.per_week}회
          {service.provider && <small>{service.provider}</small>}</li>)}</ul> : "등록된 서비스 없음"}</dd></div>
    </dl>
    {(activities.length > 0 || plan.medications.length > 0) && <details className="cd-baseline">
      <summary>일상생활·복약 정보</summary><dl className="cd-fields">
        {activities.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
        {plan.medications.length > 0 && <div><dt>복약</dt><dd><ul>{plan.medications.map((med, i) => <li key={i}>{med.name} · {med.schedule}</li>)}</ul></dd></div>}
      </dl>
    </details>}
  </section>;
}

function ClientHistory({ plan, domains }: { plan: SupportPlan; domains: DomainSpec[] }) {
  const id = plan.client.id;
  const [rows, setRows] = useState<CallHistoryRow[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    getCallHistory(controller.signal).then(history => {
      if (!controller.signal.aborted) setRows(history);
    }).catch(reason => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); });
    return () => controller.abort();
  }, [retry]);
  const recent = rows?.filter(row => row.client_id === id && isRecord(row)).slice(0, 3);
  return <div className="cd-history">
    <section aria-labelledby="cd-recent">
      <div className="cd-subhead"><h3 id="cd-recent">최근 면담</h3>
        <a className="cd-link" href={recordsLink({ clientId: id })}>면담 기록 <Icon name="arrow-right"/></a></div>
      {error ? <div className="cd-state"><p role="alert">{error}</p><button className="ci-secondary" onClick={() => setRetry(v => v + 1)}>다시 불러오기</button></div>
        : !recent ? <p className="cd-state" role="status">면담을 불러오는 중…</p>
        : !recent.length ? <p className="cd-state">검토할 수 있는 면담 기록이 없습니다.</p>
        : <ul className="cd-records">{recent.map(row => {
          const status = reviewCell(row.review_status);
          return <li key={row.session_id}><a href={recordsLink({ sessionId: row.session_id, clientId: id })}>
            <time dateTime={row.occurred_at ?? undefined}>{detailWhen(row.occurred_at)}</time>
            <span className={status.tone === "text" ? "cd-status" : "ci-chip " + status.tone}>{status.text}</span>
            <Icon name="chevron-right"/>
          </a></li>;
        })}</ul>}
    </section>
    <div className="cd-phone">
      <a className="cd-link" href={callsLink({ clientId: id })}>통화 목록 <Icon name="arrow-right"/></a>
      <CallHistoryPanel key={id} clientId={id} alias={plan.client.alias} domains={domains}
        onSessionUpdate={() => setRetry(v => v + 1)}/>
      <p className="cd-safety">실시간 응급 호출 서비스가 아닙니다. 응급 상황에서는 119에 직접 연락해 주세요.</p>
    </div>
  </div>;
}

export default function ClientsPage({ clientId }: { clientId: string | null }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<{ mode: "new" | "edit"; clientId: string | null } | null>(null);
  const [notice, setNotice] = useState("");
  const detail = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const previous = useRef(clientId);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    Promise.all([getClients(controller.signal), getDomains(controller.signal)]).then(([plans, domains]) => {
      if (!controller.signal.aborted) setDirectory({ plans, domains });
    }).catch(reason => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    const oldTitle = document.title;
    document.title = "대상자 · 돌봄이음";
    return () => { document.title = oldTitle; };
  }, []);
  useLayoutEffect(() => {
    detail.current?.scrollTo(0, 0);
    if (previous.current !== clientId && window.matchMedia("(max-width: 760px)").matches) {
      if (clientId) detail.current?.focus({ preventScroll: true });
      else if (!list.current?.querySelector(".client-picker:focus-within")) {
        const priorLink = list.current?.querySelector<HTMLAnchorElement>(`a[href="${clientsLink(previous.current)}"]`);
        (priorLink ?? list.current?.querySelector("input"))?.focus({ preventScroll: true });
      }
    }
    previous.current = clientId;
  }, [clientId]);

  const plans = [...(directory?.plans ?? [])].sort((a, b) => a.client.alias.localeCompare(b.client.alias, "ko"));
  const options = plans.map(({ client }) => ({ id: client.id, label: client.alias }));
  const visible = plans.filter(({ client }) => matchesClient({ id: client.id, label: client.alias }, query));
  const selected = clientId ? plans.find(plan => plan.client.id === clientId) : visible[0];
  function saved(plan: SupportPlan, created: boolean) {
    setDirectory(data => data && { ...data, plans: [...data.plans.filter(p => p.client.id !== plan.client.id), plan] });
    setNotice(created ? "대상자를 등록했습니다." : "지원계획을 저장했습니다.");
    setQuery(""); setEditor(null);
    window.location.hash = clientsLink(plan.client.id);
  }
  return <main className={"care-inbox client-directory" + (clientId ? " ci-detail-open" : "")}>
    <section className="ci-list" aria-label="대상자 목록" ref={list}>
      <header className="ci-list-head"><h1>대상자</h1>
        <button type="button" className="cd-add" aria-label="대상자 등록" disabled={!directory} onClick={() => setEditor({ mode: "new", clientId: null })}><Icon name="plus"/>등록</button></header>
      <div className="ci-controls">
        <ClientPicker options={options} selectedId={clientId} query={query} placeholder="이름 또는 ID 검색"
          matchOption={matchesClient}
          onQueryChange={value => {
            setQuery(value);
            if (clientId) window.location.hash = clientsLink();
          }}
          onSelect={id => {
            setQuery("");
            setNotice("");
            window.location.hash = clientsLink(id);
          }}/>
      </div>
      <div className="ci-scroll">
        {directory && <h2>{query.trim() ? "검색 결과" : "전체 대상자"} <span>{visible.length}명</span></h2>}
        {visible.map(plan => <a key={plan.client.id} className="ci-row cd-person" href={clientsLink(plan.client.id)}
          aria-current={selected?.client.id === plan.client.id ? "true" : undefined} onClick={() => setNotice("")}>
          <strong>{plan.client.alias}</strong><Icon name="chevron-right"/>
          <span className="ci-outcome">{[plan.client.age_band, checkinDays(plan.checkin_weekdays)].filter(Boolean).join(" · ")}</span>
        </a>)}
        {error ? <div className="ci-notice"><p role="alert">{error}</p><button type="button" onClick={() => setRetry(v => v + 1)}>다시 불러오기</button></div>
          : !directory ? <p className="ci-notice" role="status">대상자를 불러오는 중…</p>
          : visible.length === 0 && <p className="ci-notice">{query.trim() ? "검색 결과가 없습니다." : "등록된 대상자가 없습니다."}</p>}
      </div>
    </section>
    <div className="ci-detail" ref={detail} tabIndex={-1} aria-label="대상자 상세" role="region">
      <a className="ci-back" href={clientsLink()}><Icon name="arrow-left"/>대상자 목록</a>
      {selected && directory ? <>
        <header className="ci-topbar"><span>대상자 정보</span>
          <button type="button" className="ci-primary" onClick={() => setEditor({ mode: "edit", clientId: selected.client.id })}><Icon name="edit"/>지원계획 수정</button></header>
        <div className="cd-document">
          <header className="cd-profile"><h2>{selected.client.alias}</h2>
            <p>{[selected.client.age_band, selected.client.living].filter(Boolean).join(" · ")}</p>
          </header>
          {notice && <p className="cd-notice" role="status">{notice}</p>}
          <div className="cd-body">
            <PlanSummary plan={selected} domains={directory.domains}/>
            <ClientHistory plan={selected} domains={directory.domains}/>
          </div>
        </div>
      </> : directory && <p className="ci-notice">{clientId ? "이 대상자를 찾을 수 없습니다." : "목록에서 대상자를 선택해 주세요."}</p>}
      {clientId && !directory && (error
        ? <div className="ci-notice"><p role="alert">{error}</p><button type="button" onClick={() => setRetry(v => v + 1)}>다시 불러오기</button></div>
        : <p className="ci-notice" role="status">대상자 정보를 불러오는 중…</p>)}
    </div>
    {directory && editor && <ClientPlanPanel dialogMode={editor.mode} onDismiss={() => setEditor(null)}
      clientId={editor.clientId} domains={directory.domains} onSaved={saved}/>}
  </main>;
}
