import { useEffect, useState } from "react";
import CheckinPage from "./CheckinPage";
import StaffPage from "./StaffPage";
import VoicePage from "./VoicePage";
import { parseRoute } from "./route";

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const changed = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  function screen() {
    switch (route.kind) {
      case "home": return (
        <main className="home-page">
          <header>
            <p className="eyebrow">돌봄이음</p>
            <h1>오늘의 안부를 이어요</h1>
            <p>편하게 이야기하고, 필요한 돌봄을 함께 살펴요.</p>
          </header>
          <nav className="home-links" aria-label="화면 선택">
            <a href="#/checkin"><strong>어르신 안부 (텍스트)</strong><span>글로 오늘의 안부를 나눠요.</span></a>
            <a href="#/staff"><strong>담당자 화면</strong><span>안부 기록과 알림을 살펴요.</span></a>
            <a href="#/voice"><strong>음성 시험</strong><span>말씀을 글과 소리로 확인해요.</span></a>
          </nav>
        </main>
      );
      case "checkin": return <CheckinPage />;
      case "staff": return <StaffPage sessionId={route.sessionId} />;
      case "voice": return <VoicePage />;
      default: { const exhaustive: never = route; return exhaustive; }
    }
  }

  return <>
    {route.kind !== "home" && <nav className={`site-nav ${route.kind === "staff" ? "staff-nav" : ""}`} aria-label="주 메뉴">
      <a href="#/">돌봄이음 · 처음으로</a>
    </nav>}
    {screen()}
  </>;
}
