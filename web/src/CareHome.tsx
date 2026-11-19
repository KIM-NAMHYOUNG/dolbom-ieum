import { ChevronRight, Phone } from "lucide-react";
import "./care-home.css";

const options = [
  { href: "#/call?view=booking", label: "전화 예약", description: "안부 전화를 받을 날짜와 시간을 고르세요." },
  { href: "#/checkin", label: "글로 안부 나누기", description: "안부 질문에 글로 답할 수 있어요." },
  { href: "#/voice", label: "마이크 · 소리 확인", description: "통화 전에 내 목소리와 안내 음성을 확인하세요." },
];

export function CareHome() {
  return (
    <main className="care-home" aria-labelledby="care-home-title">
      <header className="care-intro">
        <h1 id="care-home-title">오늘의 안부</h1>
        <p>어떤 방법으로 안부를 나눌까요?</p>
      </header>

      <section className="care-call" aria-labelledby="care-call-title">
        <div>
          <h2 id="care-call-title">안부 전화</h2>
          <p>벨이 울리면 받아 편하게 말씀해 주세요.</p>
        </div>
        <a href="#/call" className="care-invite">
          <Phone size={19} aria-hidden="true" />안부 전화 받기
        </a>
      </section>

      <nav className="care-options" aria-label="안부 전화 예약과 다른 이용 방법">
        {options.map(({ href, label, description }) => (
          <a href={href} key={href}>
            <strong>{label}</strong>
            <span>{description}</span>
            <ChevronRight size={19} aria-hidden="true" />
          </a>
        ))}
      </nav>
    </main>
  );
}
