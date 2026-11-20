import { useEffect, useState } from "react";
import { CalendarClock, MessageSquare, Mic, Phone } from "lucide-react";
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

const tiles = [
  { href: "#/call", label: "전화 받기", hint: "지금 안부를 받아요", tone: "coral", Icon: Phone },
  { href: "#/call?view=booking", label: "예약", hint: "받을 시간을 정해요", tone: "amber", Icon: CalendarClock },
  { href: "#/checkin", label: "글 대화", hint: "글로 안부를 나눠요", tone: "teal", Icon: MessageSquare },
  { href: "#/voice", label: "음성 시험", hint: "마이크를 확인해요", tone: "plum", Icon: Mic },
];

export function CareHome() {
  const [rows, setRows] = useState<CallHistoryRow[] | null>(null);
  const todayLabel = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "long",
  }).format(new Date());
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
  const recent = rows?.slice(0, 8) ?? [];

  return (
    <main className="care-home" aria-labelledby="care-home-title">
      <section className="care-hero">
        <p>{todayLabel}</p>
        <h1 id="care-home-title">오늘도 안부 전해요</h1>
        <a className="care-cta" href="#/call"><Phone size={20} aria-hidden="true" />전화 받기</a>
        <div className="care-chips" aria-label="오늘 요약">
          <a className="is-wait" href="#/calls?pending=1">검토 대기 <b>{pending ?? "—"}</b></a>
          <a className="is-today" href="#/calls">오늘 통화 <b>{todayCount ?? "—"}</b></a>
        </div>
      </section>

      <nav className="care-tiles" aria-label="바로 시작">
        {tiles.map(({ href, label, hint, tone, Icon }) => (
          <a href={href} key={href} data-tone={tone}>
            <span className="care-tile-icon"><Icon size={20} aria-hidden="true" /></span>
            <strong>{label}</strong>
            <small>{hint}</small>
          </a>
        ))}
      </nav>

      <section className="care-recent" aria-labelledby="care-recent-title">
        <div className="care-recent-head">
          <h2 id="care-recent-title">최근 통화</h2>
          <a href="#/calls">전체 보기</a>
        </div>
        {rows === null && <p role="status">통화를 불러오고 있어요…</p>}
        {rows && recent.length === 0 && <p className="care-empty">아직 통화가 없어요. 전화 받기로 첫 안부를 시작하세요.</p>}
        {recent.length > 0 && <ul>
          {recent.map(row => <li key={row.call_id ?? row.session_id}>
            <a href="#/calls">
              <span className="care-initial" aria-hidden="true">{aliasMark(row.alias)}</span>
              <span>
                <strong>{row.alias}</strong>
                <small>{listWhen(row.occurred_at, new Date())} · {needsReview(row) ? "검토 대기" : row.review_status === "approved" ? "승인 완료" : "통화"}</small>
              </span>
            </a>
          </li>)}
        </ul>}
      </section>
    </main>
  );
}
