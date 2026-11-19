import { FileText, House, Link2, MessageSquare, Mic, Phone, PhoneIncoming, Users } from "lucide-react";
import type { ReactNode } from "react";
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
  const items: { id: ItemId; label: string; title: string; href: string; Icon: typeof House }[] = [
    { id: "home", label: "홈", title: "오늘의 안부", href: "#/", Icon: House },
    { id: "calls", label: "통화", title: "통화 목록", href: historyLink("calls", client), Icon: Phone },
    { id: "phone", label: "전화", title: "전화 받기", href: `#/call${clientQuery}`, Icon: PhoneIncoming },
    { id: "checkin", label: "글", title: "글 대화", href: `#/checkin${clientQuery}`, Icon: MessageSquare },
    { id: "voice", label: "음성", title: "음성 시험", href: "#/voice", Icon: Mic },
    { id: "clients", label: "대상", title: "대상자", href: "#/staff?view=clients", Icon: Users },
    { id: "records", label: "기록", title: "면담 기록", href: historyLink("records", client), Icon: FileText },
  ];

  return <div className="app-shell">
    <nav className="app-rail" aria-label="주요 메뉴">
      <a className="app-mark" href="#/" aria-label="돌봄이음 홈"><Link2 size={18} strokeWidth={2.2} aria-hidden="true" /></a>
      {items.map(item => <a key={item.id} href={item.href} title={item.title} aria-current={current === item.id ? "page" : undefined}>
        <item.Icon size={20} strokeWidth={1.75} aria-hidden="true" /><span>{item.label}</span>
      </a>)}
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
