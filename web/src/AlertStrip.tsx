import { useEffect, useState } from "react";
import type { Alert } from "./api";
import { watchAlerts } from "./care-api";
import { Icon } from "./icons";

export default function AlertStrip({ urgentOnly }: { urgentOnly: boolean }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  useEffect(() => watchAlerts(setAlerts), []);
  const fresh = alerts.filter(alert => alert.status === "new");
  const urgent = fresh.filter(alert => alert.severity === "urgent").length;
  const count = urgent || (urgentOnly ? 0 : fresh.length);
  return <div role="status">
    {count > 0 && <a className="alert-strip" data-urgent={urgent > 0 || undefined} href="#/staff">
      <Icon name="bell" size={18}/><strong>{urgent ? `긴급 알림 ${urgent}건` : `새 알림 ${count}건`}</strong>
      <span>확인하기</span><Icon name="chevron-right" size={16}/>
    </a>}
  </div>;
}
