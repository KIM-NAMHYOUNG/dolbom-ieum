import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Icon } from "./icons";
import AlertStrip from "./AlertStrip";
import { callsLink, clientsLink, recordsLink, visitLink, type Route } from "./route";

// Elders and volunteers use these screens, and the alert inbox already lists every alert.
const withoutAlertStrip: Route["kind"][] = ["call", "checkin", "voice", "speech-check", "visit", "report", "staff"];

function currentPage(route: Route) {
  if (route.kind === "review" || route.kind === "report") return "records";
  if (route.kind === "speech-check") return "voice";
  return route.kind;
}

export default function AppShell({ route, inbox, children }: {
  route: Route; inbox: boolean; canvas?: boolean; children: ReactNode;
}) {
  const page = currentPage(route);
  const clientId = "clientId" in route ? route.clientId : null;
  const schedule = new URLSearchParams({ view: "booking" });
  if (clientId) schedule.set("client", clientId);

  const links = [
    { id: "calls", label: "통화", title: "통화 현황", href: callsLink(), icon: "phone" },
    { id: "clients", label: "대상자", title: "대상자 관리", href: clientsLink(), icon: "people" },
    { id: "visit", label: "면담", title: "대면 면담", href: visitLink({ clientId }), icon: "edit" },
    { id: "records", label: "기록", title: "면담 기록", href: recordsLink(), icon: "file" },
    { id: "process", label: "과정", title: "돌봄 과정", href: "#/process", icon: "list" },
  ];
  const tools = [
    { id: "call", label: "전화 일정", href: "#/call?" + schedule, icon: "calendar" },
    { id: "checkin", label: "글 안부", href: clientId ? "#/checkin?" + new URLSearchParams({ client: clientId }) : "#/checkin", icon: "message" },
    { id: "voice", label: "음성 시험", href: "#/voice", icon: "mic" },
    { id: "staff", label: "담당자 업무", href: "#/staff", icon: "grid" },
  ];
  const menu = useRef<HTMLDetailsElement>(null);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [route]);
  const view = "view" in route ? route.view : undefined;
  useEffect(() => { main.current?.scrollTo(0, 0); }, [route.kind, view]);
  useEffect(() => {
    function clickAway(event: PointerEvent) {
      const el = menu.current;
      if (el?.open && event.target instanceof Node && !el.contains(event.target)) el.open = false;
    }
    function dismiss(event: KeyboardEvent) {
      const el = menu.current;
      if (event.key === "Escape" && el?.open) {
        el.open = false;
        el.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", clickAway);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", clickAway);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);

  return <div className="app-shell">
    <nav className="side" aria-label="주요 메뉴">
      <a className="brand" href="#/" aria-label="돌봄이음 업무 홈" title="업무 홈" aria-current={page === "home" ? "page" : undefined}>
        <span className="brand-mark"><Icon name="link" size={20} /></span><span className="brand-caption">홈</span>
      </a>
      {links.map(item => <a className="nav-destination" key={item.id} href={item.href}
        title={item.title} aria-current={page === item.id ? "page" : undefined}>
        <Icon name={item.icon} size={20} /><span>{item.label}</span>
      </a>)}
      <details className="nav-tools" ref={menu} onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}>
        <summary className="nav-destination" aria-label="업무 메뉴 더보기" title="업무 메뉴 더보기" data-active={tools.some(item => item.id === page)}>
          <Icon name="menu" size={19} /><span>더보기</span>
        </summary>
        <div className="nav-tools-list">
          {tools.map(item => <a key={item.id} href={item.href} aria-current={page === item.id ? "page" : undefined}
            onClick={() => { if (menu.current) menu.current.open = false; }}>
            <Icon name={item.icon} size={17} />{item.label}
          </a>)}
        </div>
      </details>
    </nav>
    <div className="shell-body">
      {!withoutAlertStrip.includes(route.kind) && <AlertStrip urgentOnly={route.kind !== "home"}/>}
      <div ref={main} className={"shell-main" + (inbox ? " is-inbox" : "")}>{children}</div>
    </div>
  </div>;
}
