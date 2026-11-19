import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import { apiErrorMessage, getUpcomingCheckins } from "./api";
import type { UpcomingCheckin } from "./api";
import { checkinLink } from "./route";

type Agenda =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; checkins: UpcomingCheckin[] };

const formatDay = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long", timeZone: "Asia/Seoul" });

export default function UpcomingCheckins() {
  const [agenda, setAgenda] = useState<Agenda>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void getUpcomingCheckins(controller.signal).then((checkins) => {
      if (!controller.signal.aborted) setAgenda({ kind: "ready", checkins });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setAgenda({ kind: "error", message: apiErrorMessage(error) });
    });
    return () => controller.abort();
  }, [retry]);

  const days = new Map<string, UpcomingCheckin[]>();
  if (agenda.kind === "ready") {
    for (const checkin of agenda.checkins) {
      const entries = days.get(checkin.scheduled_for);
      if (entries) entries.push(checkin);
      else days.set(checkin.scheduled_for, [checkin]);
    }
  }
  return <section className="staff-agenda" aria-labelledby="checkin-agenda">
    <h2 id="checkin-agenda"><CalendarDays aria-hidden="true" size={25} />안부 예정</h2>
    {agenda.kind === "loading" && <p role="status">안부 일정을 불러오고 있어요…</p>}
    {agenda.kind === "error" && <>
      <p role="alert">{agenda.message}</p>
      <button className="secondary" onClick={() => {
        setAgenda({ kind: "loading" });
        setRetry((count) => count + 1);
      }}>일정 다시 불러오기</button>
    </>}
    {agenda.kind === "ready" && (agenda.checkins.length === 0
      ? <p>예정된 안부가 없어요.</p>
      : Array.from(days, ([day, checkins]) => <div key={day} className="agenda-day">
        <h3><time dateTime={day}>{formatDay.format(new Date(`${day}T00:00:00+09:00`))}</time></h3>
        <ul className="upcoming-list">
          {checkins.map((checkin) => <li key={checkin.client_id}>
            <strong>{checkin.alias}</strong>
            <a className="button-link" href={checkinLink(checkin.client_id)} aria-label={`${checkin.alias} 안부 시작`}>안부 시작</a>
          </li>)}
        </ul>
      </div>))}
  </section>;
}
