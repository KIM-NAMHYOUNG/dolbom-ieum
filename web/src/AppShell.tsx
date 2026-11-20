import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { needsReview } from "./callInbox";
import { Icon } from "./icons";
import { getCallHistory } from "./phone-api";
import type { Route } from "./route";

function sectionOf(route: Route) {
  if (route.kind === "home") return "home";
  if (route.kind === "calls" || route.kind === "records" || route.kind === "review") return "desk";
  if (route.kind === "call") return "schedule";
  if (route.kind === "voice") return "voice";
  if (route.kind === "checkin") return "checkin";
  if (route.kind === "staff") return "staff";
  return "other";
}

export default function AppShell({ route, inbox, children }: {
  route: Route; inbox: boolean; canvas?: boolean; children: ReactNode;
}) {
  const client = "clientId" in route ? route.clientId : null;
  const section = sectionOf(route);
  const callsHref = client ? `#/calls?${new URLSearchParams({ client })}` : "#/calls";
  const schedule = new URLSearchParams({ view: "booking" });
  if (client) schedule.set("client", client);
  const [pending, setPending] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(rows => {
      if (!controller.signal.aborted) setPending(rows.filter(needsReview).length);
    }).catch(() => { if (!controller.signal.aborted) setPending(null); });
    return () => controller.abort();
  }, [route.kind]);

  const main = [
    { id: "home", label: "업무 홈", href: "#/", icon: "grid" },
    { id: "desk", label: "통화·면담", href: callsHref, icon: "inbox", count: pending },
    { id: "schedule", label: "전화 일정", href: `#/call?${schedule}`, icon: "calendar" },
  ];
  const extra = [
    { id: "staff", label: "대상자", href: "#/staff?view=clients", icon: "people" },
    { id: "voice", label: "음성 시험", href: "#/voice", icon: "mic" },
    { id: "checkin", label: "글 안부", href: client ? `#/checkin?${new URLSearchParams({ client })}` : "#/checkin", icon: "message" },
    { id: "records", label: "면담 기록", href: client ? `#/records?${new URLSearchParams({ client })}` : "#/records", icon: "file" },
  ];

  return <div className="app-shell">
    <aside className="side" aria-label="주요 메뉴">
      <a className="brand" href="#/"><span><Icon name="link" size={18} /></span>돌봄이음</a>
      <nav className="side-nav">
        {main.map(item => <a key={item.id} href={item.href} aria-current={section === item.id ? "page" : undefined}>
          <Icon name={item.icon} size={18} /><span>{item.label}</span>
          {item.count != null && item.count > 0 && <em>{item.count}</em>}
        </a>)}
        <p>업무</p>
        {extra.map(item => <a key={item.id} href={item.href} aria-current={section === item.id || (item.id === "records" && route.kind === "review" && route.from === "records") ? "page" : undefined}>
          <Icon name={item.icon} size={18} /><span>{item.label}</span>
        </a>)}
      </nav>
      <div className="side-foot">
        <span><i aria-hidden="true" />수신 대기 중</span>
        <a href="#/call">수신 미리보기</a>
      </div>
    </aside>
    <div className="shell-body">
      <header className="mobile-top">
        <a className="brand" href="#/"><span><Icon name="link" size={16} /></span>돌봄이음</a>
        <strong>{section === "desk" ? "통화·면담" : section === "schedule" ? "전화 일정" : section === "voice" ? "음성 시험" : section === "staff" ? "대상자" : section === "checkin" ? "글 안부" : "업무 홈"}</strong>
      </header>
      <div className={"shell-main" + (inbox ? " is-inbox" : "")}>{children}</div>
      <nav className="tabbar" aria-label="주요 메뉴">
        <a href="#/" aria-current={section === "home" ? "page" : undefined}><Icon name="grid" size={20} /><span>홈</span></a>
        <a href={callsHref} aria-current={section === "desk" ? "page" : undefined}><Icon name="inbox" size={20} /><span>통화</span></a>
        <a href={`#/call?${schedule}`} aria-current={section === "schedule" ? "page" : undefined}><Icon name="calendar" size={20} /><span>일정</span></a>
        <button type="button" aria-expanded={more} onClick={() => setMore(value => !value)}><Icon name="menu" size={20} /><span>더보기</span></button>
      </nav>
      {more && <div className="more-sheet">
        {extra.map(item => <a key={item.id} href={item.href} onClick={() => setMore(false)}>{item.label}</a>)}
        <a href="#/staff" onClick={() => setMore(false)}>작업 공간</a>
      </div>}
    </div>
  </div>;
}
