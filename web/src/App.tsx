import { useEffect, useLayoutEffect, useRef, useState } from "react";
import CheckinPage from "./CheckinPage";
import { CareHome } from "./CareHome";
import StaffPage from "./StaffPage";
import InterviewReportPage from "./InterviewReportPage";
import CallReviewList from "./CallReviewList";
import SessionReviewPage from "./SessionReviewPage";
import { Link2 } from "lucide-react";
import VoicePage from "./VoicePage";
import WebCallPage from "./WebCallPage";
import { historyLink, parseRoute } from "./route";
import type { Route } from "./route";
import { hasDemoChanged } from "./api";
import "./entry.css";
import "./review-navigation.css";

function AppHeader({ route }: { route: Route }) {
  const header = useRef<HTMLElement>(null);
  const client = "clientId" in route ? route.clientId : null;
  const resident = ["home", "call", "checkin", "voice"].includes(route.kind);
  const clientQuery = client ? `?${new URLSearchParams({ client })}` : "";
  const tabs = resident ? [
    { label: "오늘의 안부", href: "#/", current: route.kind === "home" },
    { label: "전화 받기", href: `#/call${clientQuery}`, current: route.kind === "call" },
    { label: "글 대화", href: `#/checkin${clientQuery}`, current: route.kind === "checkin" },
    { label: "음성 시험", href: "#/voice", current: route.kind === "voice" },
  ] : [
    { label: "대상자", href: "#/staff?view=clients", current: route.kind === "staff" && route.view === "clients" },
    { label: "안부 전화", href: historyLink("calls", client), current: route.kind === "calls" },
    { label: "면담 기록", href: historyLink("records", client), current: route.kind === "records" || route.kind === "review" || route.kind === "report" },
  ];
  useLayoutEffect(() => {
    const element = header.current;
    if (!element) return;
    const root = document.documentElement;
    const syncHeight = () => root.style.setProperty("--app-header-height", `${element.offsetHeight}px`);
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(element);
    return () => { observer.disconnect(); root.style.removeProperty("--app-header-height"); };
  }, []);

  return <header ref={header} className="review-navigation">
    <div className="review-navigation-inner">
      <a className="review-brand" href="#/" aria-label="돌봄이음 · 오늘의 안부로">
        <span className="review-brand-icon"><Link2 size={22} strokeWidth={2} aria-hidden="true" /></span>돌봄이음
      </a>
      <nav aria-label={resident ? "안부 이용 메뉴" : "담당자 주요 메뉴"}>
        {tabs.map(tab => <a key={tab.label} href={tab.href} aria-current={tab.current ? "page" : undefined}>{tab.label}</a>)}
      </nav>
      <a className="review-desk-link" href="#/staff" aria-current={route.kind === "staff" && !route.view ? "page" : undefined}>담당자 업무</a>
    </div>
  </header>;
}

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const [demoChanged, setDemoChanged] = useState(hasDemoChanged);
  const booking = route.kind === "call" && route.view === "booking";
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [route.kind, booking]);
  const inbox = route.kind === "calls" || route.kind === "records";
  useEffect(() => {
    document.body.classList.toggle("checkin-screen", route.kind === "checkin" || route.kind === "call");
    document.body.classList.toggle("inbox-screen", inbox);
    return () => document.body.classList.remove("checkin-screen", "inbox-screen");
  }, [route.kind, inbox]);
  useEffect(() => {
    const changed = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  useEffect(() => {
    const mark = () => setDemoChanged(true);
    window.addEventListener("dolbom:demo-changed", mark);
    if (hasDemoChanged()) mark();
    return () => window.removeEventListener("dolbom:demo-changed", mark);
  }, []);

  function screen() {
    switch (route.kind) {
      case "home": return <CareHome />;
      case "checkin": return <CheckinPage key={route.clientId ?? "checkin"} initialClientId={route.clientId ?? undefined} />;
      case "call": return <WebCallPage key={route.clientId ?? "call"} initialClientId={route.clientId ?? undefined} view={route.view} />;
      case "staff": return <StaffPage sessionId={route.sessionId} view={route.view} />;
      case "calls":
      case "records": return <CallReviewList recordsOnly={route.kind === "records"} clientId={route.clientId} pendingOnly={route.pending} />;
      case "review": return <SessionReviewPage key={route.sessionId} sessionId={route.sessionId} listHref={historyLink(route.from, route.clientId, route.pending)} />;
      case "report": return <InterviewReportPage key={route.sessionId} sessionId={route.sessionId} />;
      case "voice": return <VoicePage />;
      default: { const exhaustive: never = route; return exhaustive; }
    }
  }

  return <>
    {demoChanged && <div className="demo-workspace-notice" role="alert"><p>시연 자료가 새로 준비됐어요. 작성 중인 내용을 확인한 뒤 새 시연 화면을 열어 주세요.</p>
      <button type="button" className="secondary" onClick={() => { window.location.hash = "/staff"; window.location.reload(); }}>새 시연 화면 열기</button></div>}
    {!inbox && <AppHeader route={route} />}
    {screen()}
  </>;
}
