import { useEffect, useLayoutEffect, useState } from "react";
import CheckinPage from "./CheckinPage";
import { CareHome } from "./CareHome";
import StaffPage from "./StaffPage";
import ClientsPage from "./ClientsPage";
import InterviewReportPage from "./InterviewReportPage";
import CallsPage from "./CallsPage";
import RecordsPage from "./RecordsPage";
import ProcessPage from "./ProcessPage";
import SpeechCheckPage from "./SpeechCheckPage";
import VisitPage from "./VisitPage";
import VoicePage from "./VoicePage";
import WebCallPage from "./WebCallPage";
import AppShell from "./AppShell";
import { parseRoute } from "./route";
import { hasDemoChanged } from "./api";
import "./call-review-list.css";
import "./entry.css";
import "./review-navigation.css";
import "./shell-surfaces.css";

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const [demoChanged, setDemoChanged] = useState(hasDemoChanged);
  const booking = route.kind === "call" && route.view === "booking";
  const inbox = route.kind === "calls" || route.kind === "records" || route.kind === "review" || route.kind === "clients";
  const canvas = route.kind === "home" || route.kind === "call";
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [route.kind, booking]);
  useEffect(() => {
    document.body.classList.toggle("checkin-screen", route.kind === "checkin" || route.kind === "call");
    return () => document.body.classList.remove("checkin-screen");
  }, [route.kind]);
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
      case "staff": return <StaffPage sessionId={route.sessionId} />;
      case "clients": return <ClientsPage clientId={route.clientId}/>;
      case "calls": return <CallsPage clientId={route.clientId} callId={route.callId} sessionId={route.sessionId} filter={route.filter} day={route.day}/>;
      case "records": return <RecordsPage clientId={route.clientId} sessionId={null} from="records" filter={route.filter} day={route.day}/>;
      case "review": return <RecordsPage clientId={route.clientId} sessionId={route.sessionId} from={route.from} filter={route.filter} day={route.day} callFilter={route.callFilter} callDay={route.callDay} returnSessionId={route.returnSessionId}/>;
      case "report": return <InterviewReportPage key={route.sessionId} sessionId={route.sessionId} />;
      case "visit": return <VisitPage key={route.clientId} clientId={route.clientId} sessionId={route.sessionId}/>;
      case "process": return <ProcessPage />;
      case "voice": return <VoicePage />;
      case "speech-check": return <SpeechCheckPage />;
      default: { const exhaustive: never = route; return exhaustive; }
    }
  }

  return <div className="app-frame">
    {demoChanged && <div className="demo-workspace-notice" role="alert"><p>시연 자료가 새로 준비됐어요. 작성 중인 내용을 확인한 뒤 새 시연 화면을 열어 주세요.</p>
      <button type="button" className="secondary" onClick={() => { window.location.hash = "/staff"; window.location.reload(); }}>새 시연 화면 열기</button></div>}
    <AppShell route={route} inbox={inbox} canvas={canvas}>{screen()}</AppShell>
  </div>;
}
