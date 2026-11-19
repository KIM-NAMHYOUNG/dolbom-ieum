import { useEffect, useState } from "react";
import { CalendarClock, MessageSquare, Mic, Phone } from "lucide-react";
import { needsReview } from "./callInbox";
import { getCallHistory } from "./phone-api";
import "./care-home.css";

function seoulDay(value: string | Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(value instanceof Date ? value : new Date(value));
}

const tiles = [
  { href: "#/call", label: "전화 받기", description: "벨이 울리면 받아 말씀해 주세요.", Icon: Phone },
  { href: "#/call?view=booking", label: "전화 예약", description: "받을 날짜와 시간을 고르세요.", Icon: CalendarClock },
  { href: "#/checkin", label: "글 대화", description: "안부 질문에 글로 답할 수 있어요.", Icon: MessageSquare },
  { href: "#/voice", label: "음성 시험", description: "마이크와 안내 음성을 확인하세요.", Icon: Mic },
];

export function CareHome() {
  const [stats, setStats] = useState<{ pending: number; today: number } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(rows => {
      const today = seoulDay(new Date());
      if (!controller.signal.aborted) setStats({
        pending: rows.filter(needsReview).length,
        today: rows.filter(row => row.occurred_at && seoulDay(row.occurred_at) === today).length,
      });
    }).catch(() => { if (!controller.signal.aborted) setStats(null); });
    return () => controller.abort();
  }, []);

  return (
    <main className="care-home" aria-labelledby="care-home-title">
      <header className="page-head">
        <div>
          <h1 id="care-home-title">오늘의 안부</h1>
          <p>오늘 확인할 통화와 바로 시작할 일을 모았어요.</p>
        </div>
      </header>

      <section className="care-stats" aria-label="오늘 요약">
        <a href="#/calls?pending=1">
          <span>검토 대기</span>
          <strong>{stats ? stats.pending : "—"}</strong>
          <small>확인이 필요한 통화</small>
        </a>
        <a href="#/calls">
          <span>오늘 통화</span>
          <strong>{stats ? stats.today : "—"}</strong>
          <small>오늘 남긴 안부</small>
        </a>
      </section>

      <section className="care-tiles" aria-label="바로 시작">
        {tiles.map(({ href, label, description, Icon }) => (
          <a href={href} key={href}>
            <span className="care-tile-icon"><Icon size={22} aria-hidden="true" /></span>
            <strong>{label}</strong>
            <span>{description}</span>
          </a>
        ))}
      </section>
    </main>
  );
}
