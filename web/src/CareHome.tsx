import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { listWhen, needsReview } from "./callInbox";
import { getCallHistory, type CallHistoryRow } from "./phone-api";
import "./care-home.css";

function aliasMark(alias: string) {
  const parts = alias.trim().split(/\s+/);
  const last = parts[parts.length - 1];
  if (parts.length > 1 && last && last.length <= 2) return last;
  return alias.trim().slice(0, 1) || "어";
}

function seoulDay(value: string | Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(value instanceof Date ? value : new Date(value));
}

const upcomingStates = new Set(["scheduled", "queued", "ringing"]);
const quick = [
  { href: "#/call", label: "전화 받기", hint: "지금 안부를 받아요" },
  { href: "#/voice", label: "음성 시험", hint: "마이크를 확인해요" },
  { href: "#/checkin", label: "글 대화", hint: "글로 안부를 나눠요" },
];

export function CareHome() {
  const [rows, setRows] = useState<CallHistoryRow[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(list => {
      if (!controller.signal.aborted) setRows(list);
    }).catch(() => { if (!controller.signal.aborted) setRows([]); });
    return () => controller.abort();
  }, []);
  const today = seoulDay(new Date());
  const pending = rows?.filter(needsReview).length;
  const todayCount = rows?.filter(row => row.occurred_at && seoulDay(row.occurred_at) === today).length;
  const upcoming = rows?.filter(row => upcomingStates.has(row.state)).slice(0, 5) ?? [];
  const recent = rows?.filter(row => !upcomingStates.has(row.state)).slice(0, 8) ?? [];
  const headline = pending == null ? "통화를 확인하고 있어요" : pending > 0 ? `검토할 통화가 ${pending}건 있어요` : "검토할 통화가 없어요";

  return (
    <main className="care-home" aria-labelledby="care-home-title">
      <header className="care-lead">
        <h1 id="care-home-title">{headline}</h1>
        <a className="care-cta" href={pending ? "#/calls?pending=1" : "#/call"}>{pending ? "검토하기" : "전화 받기"}</a>
      </header>

      <section className="care-stats" aria-label="오늘 요약">
        <a href="#/calls?pending=1"><b>{pending ?? "—"}</b><span>검토 대기</span></a>
        <a href="#/calls"><b>{todayCount ?? "—"}</b><span>오늘 통화</span></a>
        <a href="#/call?view=booking"><b>{rows ? upcoming.length : "—"}</b><span>예정 통화</span></a>
        <a href="#/calls"><b>{rows ? rows.length : "—"}</b><span>전체 기록</span></a>
      </section>

      <section className="care-table" aria-labelledby="care-recent-title">
        <div className="care-block-head">
          <h2 id="care-recent-title">최근 통화</h2>
          <a href="#/calls">전체 보기</a>
        </div>
        {rows === null && <p className="care-empty" role="status">통화를 불러오고 있어요…</p>}
        {rows && recent.length === 0 && <p className="care-empty">아직 통화가 없어요. <a href="#/call">전화 받기</a></p>}
        {recent.length > 0 && <table>
          <thead><tr><th>이름</th><th>시각</th><th>상태</th></tr></thead>
          <tbody>
            {recent.map(row => <tr key={(row.call_id ?? row.session_id) + "-recent"}>
              <td>
                <a href="#/calls">
                  <span className="care-initial" aria-hidden="true">{aliasMark(row.alias)}</span>
                  {row.alias}
                </a>
              </td>
              <td>{listWhen(row.occurred_at, new Date())}</td>
              <td>{needsReview(row) ? "검토 대기" : row.review_status === "approved" ? "승인 완료" : "통화"}</td>
            </tr>)}
          </tbody>
        </table>}
      </section>

      <div className="care-side">
        <section className="care-block" aria-labelledby="care-upcoming-title">
          <div className="care-block-head">
            <h2 id="care-upcoming-title">오늘 예정</h2>
            <a href="#/call?view=booking">예약</a>
          </div>
          {rows && upcoming.length === 0 && <p className="care-empty">예정된 통화가 없어요. <a href="#/call?view=booking">시간 정하기</a></p>}
          {upcoming.length > 0 && <ul>
            {upcoming.map(row => <li key={row.call_id ?? row.session_id}>
              <a href="#/calls">
                <span>
                  <strong>{row.alias}</strong>
                  <small>{listWhen(row.occurred_at, new Date())}</small>
                </span>
                <ChevronRight size={18} aria-hidden="true" />
              </a>
            </li>)}
          </ul>}
        </section>
        <section className="care-block" aria-labelledby="care-quick-title">
          <div className="care-block-head"><h2 id="care-quick-title">빠른 작업</h2></div>
          <ul>
            {quick.map(item => <li key={item.href}>
              <a href={item.href}>
                <span><strong>{item.label}</strong><small>{item.hint}</small></span>
                <ChevronRight size={18} aria-hidden="true" />
              </a>
            </li>)}
          </ul>
        </section>
      </div>
    </main>
  );
}
