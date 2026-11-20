import { useEffect, useState } from "react";
import { FileText, House, MessageSquare, Mic, Phone, PhoneIncoming, Settings, Users } from "lucide-react";
import type { ReactNode } from "react";
import { needsReview } from "./callInbox";
import { getCallHistory } from "./phone-api";
import { historyLink } from "./route";
import type { Route } from "./route";
import "./app-shell.css";

type ItemId = "home" | "calls" | "phone" | "checkin" | "voice" | "clients" | "records";

function activeItem(route: Route): ItemId {
  switch (route.kind) {
    case "calls":
    case "review": return "calls";
    case "call": return "phone";
    case "checkin": return "checkin";
    case "voice": return "voice";
    case "staff": return "clients";
    case "records":
    case "report": return "records";
    default: return "home";
  }
}

export default function AppShell({ route, inbox, children }: { route: Route; inbox: boolean; children: ReactNode }) {
  const client = "clientId" in route ? route.clientId : null;
  const clientQuery = client ? `?${new URLSearchParams({ client })}` : "";
  const current = activeItem(route);
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getCallHistory(controller.signal).then(rows => {
      if (!controller.signal.aborted) setPending(rows.filter(needsReview).length);
    }).catch(() => { if (!controller.signal.aborted) setPending(null); });
    return () => controller.abort();
  }, [route.kind]);
  const items: { id: ItemId; label: string; title: string; href: string; Icon: typeof House; count?: number | null }[] = [
    { id: "home", label: "홈", title: "오늘의 안부", href: "#/", Icon: House },
    { id: "calls", label: "통화", title: "통화 목록", href: historyLink("calls", client), Icon: Phone, count: pending },
    { id: "phone", label: "전화", title: "전화 받기", href: `#/call${clientQuery}`, Icon: PhoneIncoming },
    { id: "checkin", label: "글", title: "글 대화", href: `#/checkin${clientQuery}`, Icon: MessageSquare },
    { id: "voice", label: "음성", title: "음성 시험", href: "#/voice", Icon: Mic },
    { id: "clients", label: "대상", title: "대상자", href: "#/staff?view=clients", Icon: Users },
    { id: "records", label: "기록", title: "면담 기록", href: historyLink("records", client), Icon: FileText },
  ];

  return <div className="app-shell">
    <nav className="app-side" aria-label="주요 메뉴">
      <a className="app-brand" href="#/">
        <span aria-hidden="true">돌</span>
        <strong>돌봄이음</strong>
      </a>
      <div className="app-nav">
        {items.map(item => <a key={item.id} href={item.href} title={item.title} aria-current={current === item.id ? "page" : undefined}>
          <item.Icon size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>{item.label}</span>
          {item.count != null && item.count > 0 && <em>{item.count}</em>}
        </a>)}
      </div>
      <div className="app-user">
        <span aria-hidden="true">직</span>
        <strong>돌봄 직원</strong>
        <a href="#/staff" aria-label="작업 공간"><Settings size={18} strokeWidth={1.75} aria-hidden="true" /></a>
      </div>
    </nav>
    <div className={"app-main" + (inbox ? " is-inbox" : "")}>
      {inbox ? children : <div className="app-page">{children}</div>}
    </div>
    <nav className="app-tabs" aria-label="주요 메뉴">
      {items.map(item => <a key={item.id} href={item.href} aria-current={current === item.id ? "page" : undefined}>
        <item.Icon size={20} strokeWidth={1.75} aria-hidden="true" /><span>{item.label}</span>
      </a>)}
    </nav>
  </div>;
}
