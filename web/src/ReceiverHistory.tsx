import { ArrowUpRight, ChevronRight, CircleAlert, PhoneIncoming, PhoneMissed, PhoneOff, RefreshCw } from "lucide-react";
import { callResultLabel } from "./callInbox";
import { seoulDay } from "./contactFilters";
import type { CallRecord } from "./phone-api";
import { callsLink, reportLink } from "./route";
import "./receiverHistory.css";

type Props = {
  calls: CallRecord[];
  clientId: string;
  loading: boolean;
  ready: boolean;
  busy: boolean;
  onRefresh: () => void;
};

const recentLimit = 5;
const clock = new Intl.DateTimeFormat("ko-KR", {
  hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul",
});
const calendar = new Intl.DateTimeFormat("ko-KR", {
  month: "long", day: "numeric", weekday: "short", timeZone: "Asia/Seoul",
});

function groupTitle(day: string | null, today: string | null, yesterday: string | null) {
  if (!day) return "종료일 미기록";
  const label = calendar.format(new Date(day + "T00:00:00+09:00"));
  if (day === today) return "오늘 · " + label;
  if (day === yesterday) return "어제 · " + label;
  return day.slice(0, 4) === today?.slice(0, 4) ? label : day.slice(0, 4) + "년 " + label;
}

function endTime(call: CallRecord): string | null {
  if (call.ended_at) return call.ended_at;
  const last = call.events.at(-1);
  return last && (last.type === call.status || last.type === "declined" || last.type === "missed") ? last.at : null;
}

function outcome(call: CallRecord): string {
  if (call.status === "no_answer") return call.session_id ? "대화 중 무응답" : "부재중";
  if (call.status === "cancelled" && call.events.at(-1)?.type === "declined") return "수신 거절";
  if (call.status === "completed") return "통화 완료";
  return callResultLabel(call.status);
}

function duration(call: CallRecord): string {
  if (!call.started_at && !call.session_id && (call.status === "cancelled" || call.status === "no_answer")) return "미연결";
  if (call.duration_seconds === null) return "통화 시간 미기록";
  const seconds = Math.floor(call.duration_seconds);
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

export default function ReceiverHistory({ calls, clientId, loading, ready, busy, onRefresh }: Props) {
  const recent = calls.filter(call => call.mode === "web" && call.client_id === clientId &&
    (call.status === "completed" || call.status === "stopped" || call.status === "escalated" || call.status === "cancelled" || call.status === "no_answer"))
    .map(call => ({ call, ended: endTime(call) }))
    .sort((a, b) => Date.parse(b.ended ?? b.call.created_at) - Date.parse(a.ended ?? a.call.created_at))
    .slice(0, recentLimit);
  const days = new Map<string | null, typeof recent>();
  for (const entry of recent) {
    const day = seoulDay(entry.ended);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(entry);
  }
  const now = new Date();
  const today = seoulDay(now);
  const yesterday = seoulDay(new Date(now.getTime() - 86_400_000));

  return <section className="rh-history" aria-labelledby="rh-title">
    <header className="rh-head">
      <h2 id="rh-title" className="rh-heading">최근 웹 통화</h2>
      <div className="rh-tools">
        <button className="rh-refresh" type="button" aria-label="통화 이력 새로고침" title="통화 이력 새로고침"
          disabled={loading || busy} onClick={onRefresh}><RefreshCw aria-hidden="true" size={16}/></button>
        <a className="rh-all" href={callsLink({ clientId })}>전체 통화 내역<ChevronRight aria-hidden="true" size={15}/></a>
      </div>
    </header>
    {loading ? <p className="rh-state" role="status">통화 이력을 불러오고 있어요.</p>
      : !ready ? <p className="rh-state" role="status">새로고침을 눌러 최근 통화를 확인해 주세요.</p>
      : null}
    {!loading && !recent.length && ready && <p className="rh-state">아직 종료된 웹 통화가 없어요.</p>}
    {Array.from(days, ([day, entries]) => {
      const heading = groupTitle(day, today, yesterday);
      return <div className="rh-day" key={day ?? "unknown"}>
        <h3>{heading}</h3>
        <ul aria-label={heading + " 통화 내역"}>
          {entries.map(({ call, ended }) => {
            const label = outcome(call);
            const time = ended ? clock.format(new Date(ended)) : "시각 미기록";
            const ResultIcon = call.status === "no_answer" ? PhoneMissed : call.status === "cancelled" ? PhoneOff
              : call.status === "escalated" ? CircleAlert : PhoneIncoming;
            return <li key={call.id}>
              <a className="rh-result" data-status={call.status} href={callsLink({ clientId, callId: call.id })}
                aria-label={`${heading} ${time} ${label} 상세 보기`}>
                <span className="rh-icon"><ResultIcon aria-hidden="true" size={18}/></span>
                <span className="rh-entry"><strong>{label}</strong><small>{duration(call)}</small></span>
                {ended ? <time dateTime={ended}>{time}</time> : <span className="rh-time">{time}</span>}
                <ChevronRight className="rh-next" aria-hidden="true" size={15}/>
              </a>
              {call.session_id && <a className="rh-links" href={reportLink(call.session_id)}>면담 결과지<ArrowUpRight aria-hidden="true" size={13}/></a>}
            </li>;
          })}
        </ul>
      </div>;
    })}
    <p className="rh-foot">웹 통화는 대화 원문만 보관합니다.</p>
  </section>;
}
