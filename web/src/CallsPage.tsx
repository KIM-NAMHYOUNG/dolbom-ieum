import { useEffect, useState, useSyncExternalStore } from "react";
import { apiErrorMessage, getClients } from "./api";
import ClientPicker, { normalizeClientSearch } from "./ClientPicker";
import { detailWhen, rowKey } from "./callInbox";
import { contactCategory, matchesContact, seoulDay } from "./contactFilters";
import ContactDetail from "./ContactDetail";
import { bookingLink, channels, contactStatus } from "./contactPresentation";
import { Icon } from "./icons";
import { getCallHistory, getClientCalls, type CallHistoryRow } from "./phone-api";
import { callsLink, type CallFilter } from "./route";
import "./call-review-list.css";
import "./calls-page.css";

type Props = {
  clientId: string | null;
  callId: string | null;
  sessionId: string | null;
  filter: CallFilter;
  day: string | null;
};
type HistoryResult = { data: CallHistoryRow[]; reservations?: "checking" | "partial" } | { error: string } | null;
type Directory = { names: Map<string, string> } | { error: string };
const filters: { value: CallFilter; label: string }[] = [
  { value: "all", label: "전체" }, { value: "finished", label: "완료" }, { value: "scheduled", label: "예약" },
  { value: "active", label: "진행 중" }, { value: "missed", label: "부재·무응답" }, { value: "cancelled", label: "취소" },
];
const dayFormat = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "short" });
const clockFormat = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const mobileQuery = "(max-width: 760px)";
function subscribeMobile(callback: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export default function CallsPage({ clientId, callId, sessionId, filter, day }: Props) {
  const [history, setHistory] = useState<HistoryResult>(null);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const mobile = useSyncExternalStore(subscribeMobile, () => window.matchMedia(mobileQuery).matches);
  useEffect(() => {
    if (clientId) setQuery("");
  }, [clientId]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getClients(signal).then(plans => {
      if (!signal.aborted) setDirectory({ names: new Map(plans.map(({ client }) => [client.id, client.alias])) });
    }).catch(error => {
      if (!signal.aborted) setDirectory({ error: apiErrorMessage(error) });
    });
    getCallHistory(signal)
      .then(async rows => {
        if (signal.aborted) return;
        // Older servers return queued for both immediate and scheduled web calls.
        const queuedClients = new Set(rows.filter(row => row.channel === "web" && row.state === "queued").map(row => row.client_id));
        if (!queuedClients.size) {
          setHistory({ data: rows });
          return;
        }
        setHistory({ data: rows, reservations: "checking" });
        const snapshots = await Promise.allSettled([...queuedClients].map(id => getClientCalls(id, signal)));
        if (signal.aborted) return;
        const scheduled = new Map<string, string>();
        for (const snapshot of snapshots) {
          if (snapshot.status === "fulfilled") {
            for (const call of snapshot.value) {
              if (call.mode === "web" && call.status === "queued" && call.scheduled_for) scheduled.set(call.id, call.scheduled_for);
            }
          }
        }
        const data = rows.map(row => {
          const scheduledFor = row.call_id && row.state === "queued" ? scheduled.get(row.call_id) : null;
          return scheduledFor ? { ...row, state: "scheduled" as const, occurred_at: scheduledFor } : row;
        });
        setHistory({ data, reservations: snapshots.some(snapshot => snapshot.status === "rejected") ? "partial" : undefined });
      })
      .catch(error => { if (!controller.signal.aborted) setHistory({ error: apiErrorMessage(error) }); });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    const previous = document.title;
    document.title = "통화 내역 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);

  const rows = history && "data" in history ? history.data : [];
  const reservations = history && "data" in history ? history.reservations : undefined;
  const clients = new Map(rows.map(row => [row.client_id, row.alias]));
  if (directory && "names" in directory) {
    for (const [id, name] of directory.names) clients.set(id, name);
  }
  if (clientId && !clients.has(clientId)) clients.set(clientId, clientId);
  const options = [...clients].map(([id, label]) => ({ id, label })).sort((a, b) =>
    a.label.localeCompare(b.label, "ko") || a.id.localeCompare(b.id));
  const needle = clientId ? "" : normalizeClientSearch(query);
  const matchingRows = rows.filter(row => matchesContact(row, "all", day) && (!needle || normalizeClientSearch([
    clients.get(row.client_id), row.alias, channels[row.channel], contactStatus(row), row.occurred_at, detailWhen(row.occurred_at),
  ].join(" ")).includes(needle)));
  const matchingClientIds = new Set(matchingRows.map(row => row.client_id));
  const scoped = clientId ? matchingRows.filter(row => row.client_id === clientId) : matchingRows;
  const counts: Record<CallFilter, number> = { all: scoped.length, active: 0, finished: 0, scheduled: 0, missed: 0, cancelled: 0 };
  for (const row of scoped) counts[contactCategory(row.state)]++;
  const visible = scoped.filter(row => matchesContact(row, filter, null)).sort((a, b) => {
    if (!a.occurred_at || !b.occurred_at) return Number(!a.occurred_at) - Number(!b.occurred_at);
    const delta = Date.parse(a.occurred_at) - Date.parse(b.occurred_at);
    return filter === "scheduled" ? delta : -delta;
  });
  const days = new Map<string, CallHistoryRow[]>();
  for (const row of visible) {
    const heading = row.occurred_at ? dayFormat.format(new Date(row.occurred_at)) : "일자 미기록";
    const group = days.get(heading);
    if (group) group.push(row);
    else days.set(heading, [row]);
  }
  const explicit = Boolean(callId || sessionId);
  const selected = explicit
    ? visible.find(row => callId ? row.call_id === callId : row.session_id === sessionId)
    : mobile ? undefined : visible[0];
  const selectedTime = selected?.occurred_at ? Date.parse(selected.occurred_at) : NaN;
  const previousContacts = selected ? rows.filter(row => {
    const category = contactCategory(row.state);
    return row.client_id === selected.client_id && row.occurred_at && Date.parse(row.occurred_at) < selectedTime &&
      (category === "finished" || category === "missed" || category === "cancelled");
  }).sort((a, b) => Date.parse(b.occurred_at!) - Date.parse(a.occurred_at!)).slice(0, 3) : [];
  const listHref = callsLink({ clientId, filter, day });
  const today = seoulDay(new Date());
  const statusLabel = filters.find(option => option.value === filter)?.label;
  let historyNotice;
  if (!history) {
    historyNotice = <p className="ci-notice" role="status">연락 내역을 불러오는 중입니다.</p>;
  } else if ("error" in history) {
    historyNotice = <div className="ci-notice" role="alert">{history.error} <button type="button" onClick={() => {
      setHistory(null);
      setAttempt(n => n + 1);
    }}>다시 불러오기</button></div>;
  }

  return <main className={"care-inbox calls-page" + (explicit ? " ci-detail-open" : "")}>
    <section className="ci-list" aria-label="연락 목록">
      <header className="cl-heading"><h1>통화 내역</h1>
        <a className="ci-secondary" href={bookingLink(clientId)}><Icon name="plus" size={15}/>전화 예약</a>
      </header>
      <nav className="cl-status-tabs" aria-label="통화 상태">
        {filters.map(option => <a key={option.value} href={callsLink({ clientId, filter: option.value, day })}
          aria-current={filter === option.value ? "page" : undefined}>
          {option.label}{history && "data" in history && <span>{counts[option.value]}</span>}
        </a>)}
      </nav>
      <div className="ci-controls cl-controls">
        <ClientPicker options={options} selectedId={clientId} query={query} placeholder="대상자 또는 통화 내역 검색"
          matchOption={(option, text) => normalizeClientSearch(option.label).includes(normalizeClientSearch(text)) ||
            (normalizeClientSearch(text) === needle && matchingClientIds.has(option.id))}
          onQueryChange={value => {
            setQuery(value);
            if (clientId || explicit) window.location.hash = callsLink({ filter, day });
          }}
          onSelect={id => {
            setQuery("");
            window.location.hash = callsLink({ clientId: id, filter, day });
          }}/>
        <div className="cl-date-tools" role="group" aria-label="날짜별 조회">
          <label className="cl-date"><input type="date" aria-label="조회 날짜" value={day ?? ""}
            onChange={event => { window.location.hash = callsLink({ clientId, filter, day: event.currentTarget.value }); }}/></label>
          <div className="cl-date-shortcuts">
            <a href={callsLink({ clientId, filter })} aria-current={!day ? "true" : undefined}>전체 날짜</a>
            <a href={callsLink({ clientId, filter, day: today })} aria-current={day === today ? "date" : undefined}>오늘</a>
          </div>
        </div>
      </div>
      <div className="ci-scroll">
        {historyNotice}
        {directory && "error" in directory && <p className="ci-notice" role="alert">등록 대상자 목록을 불러오지 못했습니다. <button type="button" onClick={() => setAttempt(n => n + 1)}>다시 불러오기</button></p>}
        {reservations === "partial" && <p className="ci-notice" role="status">일부 웹 전화의 예약 여부를 확인하지 못했습니다. <button type="button" onClick={() => setAttempt(n => n + 1)}>다시 확인</button></p>}
        {reservations === "checking" && filter === "scheduled" && <p className="ci-notice" role="status">예약 내역을 확인하는 중입니다.</p>}
        {history && "data" in history && !visible.length && (filter !== "scheduled" || !reservations) && <p className="ci-notice" role="status">
          {day && <>{day} · </>}{filter === "all" ? "해당하는 통화 내역" : statusLabel + " 내역"}이 없습니다.
        </p>}
        {[...days].map(([heading, contacts]) => <section key={heading}><h2>{heading}</h2>{contacts.map(row =>
          <a className="ci-row cl-row" aria-current={row === selected ? "true" : undefined} key={rowKey(row)}
            href={callsLink({ clientId, filter, day, callId: row.call_id, sessionId: row.call_id ? null : row.session_id })}>
            <strong>{row.alias}</strong>
            <span className="cl-row-channel">{channels[row.channel]}</span>
            <time dateTime={row.occurred_at ?? undefined}>{row.occurred_at ? clockFormat.format(new Date(row.occurred_at)) : "—"}</time>
            <span className="cl-state" data-state={row.state}>{contactStatus(row)}</span>
          </a>)}</section>)}
      </div>
    </section>
    <section className="ci-detail" aria-label="연락 상세" key={selected ? rowKey(selected) : "empty"}>
      {explicit && <a className="ci-back" href={listHref}><Icon name="arrow-left" size={15} />통화 목록</a>}
      {selected && <ContactDetail row={selected} clientId={clientId} filter={filter} day={day} />}
      {previousContacts.length > 0 && <section className="cl-previous" aria-label="이 대상자의 이전 연락">
        <h3>이 대상자의 이전 연락</h3>
        <ul>{previousContacts.map(row => <li key={rowKey(row)}>
          <a href={callsLink({
            clientId, callId: row.call_id, sessionId: row.call_id ? null : row.session_id,
            filter: matchesContact(row, filter, null) ? filter : "all", day: matchesContact(row, "all", day) ? day : null,
          })} onClick={() => { if (!scoped.includes(row)) setQuery(""); }}>
            <span>{channels[row.channel]} · {contactStatus(row)}</span>
            <time dateTime={row.occurred_at ?? undefined}>{detailWhen(row.occurred_at)}</time>
            <Icon name="chevron-right" size={14} />
          </a>
        </li>)}</ul>
      </section>}
      {!selected && explicit && mobile && historyNotice}
      {!selected && history && "data" in history && (explicit || visible.length > 0) && <p className="ci-notice">
        {explicit ? "선택한 연락을 찾을 수 없습니다." : "목록에서 연락을 선택해 주세요."}
      </p>}
    </section>
  </main>;
}
