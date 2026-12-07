import { Fragment, useEffect, useState } from "react";
import { apiErrorMessage, getClients } from "./api";
import { callResultLabel, groupRecordsByPerson, isRecord, reviewCell } from "./callInbox";
import ClientPicker, { normalizeClientSearch } from "./ClientPicker";
import { seoulDay } from "./contactFilters";
import DeskReview from "./DeskReview";
import { Icon } from "./icons";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import { callsLink, recordsLink, type CallFilter, type RecordFilter } from "./route";
import { getInterviewReview, type InterviewReview } from "./session-review-api";
import "./call-review-list.css";
import "./records-page.css";

type RecordsProps = {
  clientId: string | null;
  sessionId: string | null;
  filter: RecordFilter;
  day: string | null;
  from: "calls" | "records";
  callFilter?: CallFilter;
  callDay?: string | null;
  returnSessionId?: string | null;
};

const channels = { web: "웹 안부 전화", demo: "모의 통화", checkin: "글 안부 대화", visit: "대면 면담" };
const recordFilters: { value: RecordFilter; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "pending", label: "검토 대기" },
  { value: "draft", label: "초안" },
  { value: "approved", label: "승인 완료" },
];
const combinedFilter = { value: "needs", label: "검토 필요" } as const;
const dateFormat = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZone: "Asia/Seoul",
});
const dayFormat = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "long", day: "numeric", weekday: "long", timeZone: "Asia/Seoul",
});
const shortDayFormat = new Intl.DateTimeFormat("ko-KR", {
  month: "long", day: "numeric", timeZone: "Asia/Seoul",
});
const timeFormat = new Intl.DateTimeFormat("ko-KR", {
  hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul",
});

function matchesFilter(row: CallHistoryRow, filter: RecordFilter) {
  if (filter === "needs") return row.review_status === "pending" || row.review_status === "draft";
  return filter === "all" || row.review_status === filter;
}

type History = { rows: CallHistoryRow[] } | { error: string };
type ClientDirectory = { names: Map<string, string> } | { error: string };
type DocumentState = { review: InterviewReview } | { error: string };

function RecordDatePicker({ review, current, rows, sessionHref }: {
  review: InterviewReview; current: CallHistoryRow; rows: CallHistoryRow[]; sessionHref: (id: string) => string;
}) {
  const records = rows.filter(row => row.client_id === review.client_id && isRecord(row) && row.session_id !== review.session_id);
  const days = groupRecordsByPerson([current, ...records])[0].days;
  const selectedDay = seoulDay(current.occurred_at);
  const sessions = days.get(selectedDay) ?? [];
  return <div className="rd-record-picker" role="group" aria-label="이 대상자의 면담 기록">
    <label>면담 날짜
      <select value={selectedDay ?? ""} onChange={event => {
        const next = days.get(event.currentTarget.value || null)?.[0]?.session_id;
        if (next) window.location.hash = sessionHref(next);
      }}>
        {[...days.keys()].map(day => <option key={day ?? "undated"} value={day ?? ""}>
          {day ? dayFormat.format(new Date(day)) : "일자 미기록"}
        </option>)}
      </select>
    </label>
    {sessions.length > 1 ? <label>면담 시각
      <select value={review.session_id} onChange={event => { window.location.hash = sessionHref(event.currentTarget.value); }}>
        {sessions.map((row, index) => <option key={row.session_id} value={row.session_id!}>
          {index + 1}. {row.occurred_at ? timeFormat.format(new Date(row.occurred_at)) : "시각 미기록"} · {channels[row.channel]}
        </option>)}
      </select>
    </label> : <span>{current.occurred_at ? timeFormat.format(new Date(current.occurred_at)) : "시각 미기록"} · {channels[current.channel]}</span>}
    <span>{callResultLabel(current.state)}</span>
  </div>;
}

function RecordDocument({ sessionId, history, sessionHref, backHref, backLabel, retryHistory, onSaved }: {
  sessionId: string;
  history: History | null;
  sessionHref: (id: string) => string;
  backHref: string;
  backLabel: string;
  retryHistory: () => void;
  onSaved: (review: InterviewReview) => void;
}) {
  const [documentState, setDocumentState] = useState<DocumentState | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getInterviewReview(sessionId, controller.signal).then(review => {
      if (!controller.signal.aborted) setDocumentState({ review });
    }).catch(error => {
      if (!controller.signal.aborted) setDocumentState({ error: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [sessionId, retry]);

  const review = documentState && "review" in documentState ? documentState.review : null;
  const rows = history && "rows" in history ? history.rows : [];
  const row = rows.find(item => item.session_id === sessionId && item.client_id === review?.client_id);
  const current: CallHistoryRow | null = row ?? (review && {
    session_id: sessionId, client_id: review.client_id, alias: review.alias, call_id: null,
    channel: review.channel ?? "checkin", occurred_at: review.started_at, state: review.session_state, review_status: null,
  });
  return <main className="care-inbox record-document">
    <div className="rd-document-inner">
      <a className="rd-back" href={backHref}><Icon name="arrow-left" size={16}/>{backLabel}</a>
      {history && "error" in history && <p className="ci-feedback" role="alert">
        면담 날짜 목록을 불러오지 못했습니다. <button type="button" onClick={retryHistory}>다시 불러오기</button>
      </p>}
      {review && current ? <DeskReview review={review} listStatus={current.review_status}
        channelLabel={channels[current.channel]} occurredAt={current.occurred_at} result={callResultLabel(current.state)}
        dateNavigation={history && "rows" in history ? <RecordDatePicker review={review} current={current} rows={rows} sessionHref={sessionHref}/> : undefined}
        onSaved={next => { setDocumentState({ review: next }); onSaved(next); }}/>
      : documentState && "error" in documentState ? <div className="rd-message" role="alert">
        {documentState.error} <button className="btn" type="button" onClick={() => { setDocumentState(null); setRetry(n => n + 1); }}>다시 불러오기</button>
      </div> : <p className="rd-message" role="status">면담 기록을 불러오는 중입니다.</p>}
    </div>
  </main>;
}

export default function RecordsPage({ clientId, sessionId, filter, day, from, callFilter = "all", callDay = null, returnSessionId }: RecordsProps) {
  const [history, setHistory] = useState<History | null>(null);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [directory, setDirectory] = useState<ClientDirectory | null>(null);
  const isArchive = !sessionId;

  useEffect(() => {
    if (clientId) setQuery("");
  }, [clientId]);

  useEffect(() => {
    if (!isArchive) return;
    const controller = new AbortController();
    getClients(controller.signal).then(plans => {
      if (!controller.signal.aborted) setDirectory({ names: new Map(plans.map(({ client }) => [client.id, client.alias])) });
    }).catch(error => {
      if (!controller.signal.aborted) setDirectory({ error: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [isArchive, retry]);

  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(rows => {
      if (!controller.signal.aborted) setHistory({ rows });
    }).catch(error => {
      if (!controller.signal.aborted) setHistory({ error: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    const previous = document.title;
    document.title = "면담 기록 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);

  const allRows = history && "rows" in history ? history.rows : [];
  if (sessionId) {
    const fromCalls = from === "calls";
    const originSession = returnSessionId ?? sessionId;
    return <RecordDocument key={sessionId} sessionId={sessionId} history={history}
      sessionHref={id => recordsLink({ sessionId: id, clientId, filter, day, from, callFilter, callDay, returnSessionId: originSession })}
      backHref={fromCalls ? callsLink({ clientId, sessionId: originSession, filter: callFilter, day: callDay }) : recordsLink({ clientId, filter, day })}
      backLabel={fromCalls ? "통화 이력으로 돌아가기" : "기록 목록으로 돌아가기"}
      retryHistory={() => { setHistory(null); setRetry(n => n + 1); }}
      onSaved={next => {
        setHistory(current => current && "rows" in current ? {
          rows: current.rows.map(item => item.session_id === next.session_id ? { ...item, review_status: next.status } : item),
        } : current);
        setRetry(n => n + 1);
      }}/>;
  }

  const documents = allRows.filter(isRecord);
  const names = new Map(allRows.map(row => [row.client_id, row.alias]));
  if (directory && "names" in directory) {
    for (const [id, alias] of directory.names) names.set(id, alias);
  }
  if (clientId && !names.has(clientId)) names.set(clientId, clientId);
  const clientName = clientId && names.get(clientId);
  const options = [...names].map(([id, label]) => ({ id, label })).sort((a, b) =>
    a.label.localeCompare(b.label, "ko") || a.id.localeCompare(b.id));
  const needle = clientId ? "" : normalizeClientSearch(query);
  const scoped = documents.filter(row =>
    (!clientId || row.client_id === clientId) && (!day || seoulDay(row.occurred_at) === day) &&
    (!needle || normalizeClientSearch(names.get(row.client_id) ?? row.alias).includes(needle) || normalizeClientSearch(row.alias).includes(needle)));
  const matching = scoped.filter(row => matchesFilter(row, filter));
  const people = groupRecordsByPerson(matching);
  const loaded = history && "rows" in history;
  const today = seoulDay(new Date());
  const tabs = filter === "needs" ? [...recordFilters, combinedFilter] : recordFilters;

  return <main className="records-page">
    <div className="rd-workspace">
      {clientId && <a className="rd-back-all" href={recordsLink({ filter, day })} onClick={() => setQuery("")}><Icon name="arrow-left" size={15}/>전체 대상자</a>}
      <header className="rd-heading"><h1 id="rd-archive-heading">{clientName ?? "면담 기록"}</h1>
        {loaded && <span className="rd-result-count" aria-live="polite">{!clientId && `대상자 ${people.length}명 · `}면담 기록 {matching.length}건</span>}
      </header>
      <nav className="rd-filters" aria-label="면담 문서 상태">
        {tabs.map(tab => <a key={tab.value} href={recordsLink({ clientId, filter: tab.value, day })}
          aria-current={filter === tab.value ? "page" : undefined}>
          {tab.label}{loaded && <span>{scoped.filter(row => matchesFilter(row, tab.value)).length}</span>}
        </a>)}
      </nav>
      <div className="rd-toolbar">
        <ClientPicker options={options} selectedId={clientId} query={query}
          onQueryChange={text => {
            setQuery(text);
            if (clientId) window.location.hash = recordsLink({ filter, day });
          }}
          onSelect={id => {
            setQuery("");
            window.location.hash = recordsLink({ clientId: id, filter, day });
          }}/>
        <div className="rd-day-tools">
          <label className="rd-date">통화 날짜
            <input type="date" value={day ?? ""} onChange={event => {
              window.location.hash = recordsLink({ clientId, filter, day: event.currentTarget.value });
            }}/>
          </label>
          <div className="rd-date-shortcuts">
            <a href={recordsLink({ clientId, filter })} aria-current={!day ? "true" : undefined}>전체 날짜</a>
            <a href={recordsLink({ clientId, filter, day: today })} aria-current={day === today ? "date" : undefined}>오늘</a>
          </div>
        </div>
      </div>
      {directory && "error" in directory && <p className="ci-feedback" role="alert">
        등록 대상자 목록을 불러오지 못했습니다. <button className="btn" type="button" onClick={() => setRetry(n => n + 1)}>다시 불러오기</button>
      </p>}
      {!history ? <p className="rd-message" role="status">기록 목록을 불러오는 중입니다.</p>
      : "error" in history ? <div className="rd-message" role="alert">{history.error}
        <button className="btn" type="button" onClick={() => { setHistory(null); setRetry(n => n + 1); }}>다시 불러오기</button>
      </div> : people.length === 0 ? <div className="rd-empty" role="status">
        <Icon name="file" size={26}/>
        {day && <time dateTime={day}>{dayFormat.format(new Date(day))}</time>}
        <p>{documents.length === 0 ? "아직 작성된 면담 기록이 없습니다." : "선택한 조건에 맞는 면담 기록이 없습니다."}</p>
        {documents.length > 0 && <a href={recordsLink({})} onClick={() => setQuery("")}>전체 기록 보기</a>}
      </div> : <div className="rd-people">
        {people.map(person => <section key={person.clientId} className="rd-person" aria-labelledby={clientId ? "rd-archive-heading" : "rd-person-" + person.clientId}>
          {!clientId && <header className="rd-person-heading">
            <h2 id={"rd-person-" + person.clientId}>{person.alias}</h2>
            <span className="rd-person-count">면담 {person.count}건</span>
          </header>}
          {[...person.days].map(([groupDay, rows], index, days) => {
            const year = groupDay?.slice(0, 4);
            return <Fragment key={groupDay ?? "undated"}>
              {year && year !== days[index - 1]?.[0]?.slice(0, 4) && <div className="rd-year">{year}년</div>}
              <div className="rd-day-group">
                <h3 className="rd-day-stamp">{groupDay
                  ? <time dateTime={groupDay} aria-label={dayFormat.format(new Date(groupDay))}>{shortDayFormat.format(new Date(groupDay))}</time>
                  : "일자 미기록"}</h3>
                <ul>{rows.map(row => {
                  const at = groupDay && row.occurred_at ? new Date(row.occurred_at) : null;
                  const status = reviewCell(row.review_status).text;
                  return <li key={row.session_id}>
                    <a className="rd-record-link" href={recordsLink({ clientId, filter, day, sessionId: row.session_id })}
                      aria-label={[row.alias + " 면담 기록 열기", at ? dateFormat.format(at) : "시각 미기록", channels[row.channel], status].join(", ")}>
                      <span className="rd-entry-title">{channels[row.channel]} 면담 기록</span>
                      {at ? <time dateTime={row.occurred_at ?? undefined}>{timeFormat.format(at)}</time> : <span className="rd-time">시각 미기록</span>}
                      <span className={"rd-status rd-" + row.review_status}>{status}</span>
                      <Icon name="chevron-right" size={15}/>
                    </a>
                  </li>;
                })}</ul>
              </div>
            </Fragment>;
          })}
        </section>)}
      </div>}
    </div>
  </main>;
}
