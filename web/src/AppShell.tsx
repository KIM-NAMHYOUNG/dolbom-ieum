import type { ReactNode } from "react";
import { Icon } from "./icons";
import type { Route } from "./route";
import "./app-shell.css";
import "./desk.css";

type Section = "home" | "desk" | "schedule" | "other";

function sectionOf(route: Route): Section {
  if (route.kind === "home") return "home";
  if (route.kind === "calls" || route.kind === "records" || route.kind === "review") return "desk";
  if (route.kind === "call") return "schedule";
  return "other";
}

export default function AppShell({ route, inbox, canvas, children }: {
  route: Route; inbox: boolean; canvas: boolean; children: ReactNode;
}) {
  const client = "clientId" in route ? route.clientId : null;
  const section = sectionOf(route);
  const callsHref = client ? `#/calls?${new URLSearchParams({ client })}` : "#/calls";
  const scheduleParams = new URLSearchParams({ view: "booking" });
  if (client) scheduleParams.set("client", client);
  const tools: { href: string; label: string; current: boolean }[] = [
    { href: client ? `#/checkin?${new URLSearchParams({ client })}` : "#/checkin", label: "글 안부", current: route.kind === "checkin" },
    { href: "#/voice", label: "음성 시험", current: route.kind === "voice" },
    { href: "#/staff?view=clients", label: "대상자", current: route.kind === "staff" },
    { href: client ? `#/records?${new URLSearchParams({ client })}` : "#/records", label: "면담 기록", current: route.kind === "records" || (route.kind === "review" && route.from === "records") },
    { href: "#/staff", label: "작업 공간", current: false },
  ];
  const nav = [
    ["home", "업무 홈", "#/"],
    ["desk", "통화·면담", callsHref],
    ["schedule", "전화 일정", `#/call?${scheduleParams}`],
  ] as const;

  return <div className="app-shell md-app">
    <header className="md-global">
      <a className="md-logo" href="#/" aria-label="돌봄이음 업무 홈"><span className="md-logo-mark"><Icon name="link" size={23} /></span>돌봄이음</a>
      <nav className="md-global-nav" aria-label="주 메뉴">
        {nav.map(([id, label, href]) => <a key={id} href={href} aria-current={section === id ? "page" : undefined}>{label}</a>)}
      </nav>
      <details className="md-tools">
        <summary><span aria-hidden="true">●</span> 다른 업무</summary>
        <nav aria-label="다른 업무">
          {tools.map(item => <a key={item.label} href={item.href} aria-current={item.current ? "page" : undefined}>{item.label}</a>)}
        </nav>
      </details>
    </header>
    <div className={"md-paper app-main" + (inbox ? " is-inbox" : "")}>
      {inbox ? children : <div className={"app-page" + (canvas ? " is-canvas" : "")}>{children}</div>}
    </div>
  </div>;
}
