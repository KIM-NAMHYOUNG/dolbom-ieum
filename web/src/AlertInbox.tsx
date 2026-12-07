import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { apiErrorMessage, getAlerts, updateAlertStatus } from "./api";
import type { Alert, DomainSpec, Severity, SupportPlan } from "./api";
import { watchAlerts } from "./care-api";
import { emergencyBrief } from "./careProgress";
import EmergencyBrief from "./EmergencyBrief";
import { alertStatusLabels, emergencyHotlines, emergencyLabels, formatFactValue, severityLabels, sourceLabels } from "./presentation";
import { callsLink, staffLink } from "./route";

const severities: Severity[] = ["urgent", "warning", "watch"];

function ruleLabel(alert: Alert, domains: DomainSpec[]): string | null {
  if (alert.source === "no_answer") {
    if (alert.rule_id === "no_answer.missed") return "안부 전화를 받지 않음";
    return alert.rule_id === "no_answer.declined" ? "안부 전화를 거절함" : "다시 물은 뒤에도 응답 없음";
  }
  if (alert.source === "emergency_rule") {
    const [, category] = alert.rule_id.split(".");
    const label = emergencyLabels[category];
    if (!label) return null;
    if (alert.rule_id.endsWith(".denied")) return `${label} 이후 응급 여부를 명확히 부정함`;
    if (alert.rule_id.endsWith(".visit")) return `${label} · 면담자가 다시 확인할 내용`;
    return alert.rule_id.endsWith(".unanswered") ? `${label} 이후 확인 질문에 응답 없음` : label;
  }
  for (const domain of domains) {
    const rule = domain.rules.find(({ id }) => id === alert.rule_id);
    const item = domain.items.find(({ key }) => key === rule?.item);
    if (!rule || !item) continue;
    if (rule.kind === "event") {
      return `${item.label} · ${formatFactValue(item, rule.equals)} ${rule.occurrences}회 확인`;
    }
    return `${item.label} · 확인값 ${rule.sessions}개에서 연속 ${rule.kind === "increase" ? "증가" : "감소"}`;
  }
  return null;
}

export function AlertCard({ alert, domains, details }: {
  alert: Alert; domains: DomainSpec[];
  details?: { plan: SupportPlan | undefined; alias: string; busy: boolean; onAdvance: () => void; onOpenSession: (sessionId: string) => void };
}) {
  const rule = ruleLabel(alert, domains);
  return <article className={`alert-card severity-${alert.severity}`} data-source={alert.source}>
    <div className="badge-list alert-meta">
      {details && <strong>{details.alias}</strong>}
      <span className={`badge severity-${alert.severity}`}>{severityLabels[alert.severity]}</span>
      <span className="alert-source">{sourceLabels[alert.source]}</span>
      <span className="badge alert-status">{alertStatusLabels[alert.status]}</span>
    </div>
    <p className="alert-rule">
      {rule ? <span>{rule}</span> : <><strong>적용 규칙</strong> <code>{alert.rule_id}</code></>}
    </p>
    {alert.evidence_quotes.length === 0
      ? <p className="alert-evidence-empty">연결된 근거 발화 없음{rule && <> · 규칙 코드 <code>{alert.rule_id}</code></>}</p>
      : <details className="alert-evidence">
        <summary>근거 발화 {alert.evidence_quotes.length}건</summary>
        {alert.source === "change_rule" && alert.evidence_quotes.length > 1 && <p className="helper">변화를 비교하기 위해 이전 안부의 발화도 함께 표시합니다.</p>}
        {alert.evidence_quotes.map((quote, index) => <blockquote key={index}>{quote}</blockquote>)}
        {rule && <p className="alert-rule-source">규칙 코드 <code>{alert.rule_id}</code></p>}
      </details>}
    {details?.plan && rule && alert.severity === "urgent" && alert.source === "emergency_rule" && alert.status !== "resolved"
      && <EmergencyBrief hotline={emergencyHotlines[alert.rule_id.split(".")[1]]} text={emergencyBrief({ alert, plan: details.plan, label: rule })}/>}
    {details && <div className="alert-actions">
      {alert.session_id === null ? <a href={callsLink({ callId: alert.call_id })}>통화 내역 보기</a>
        : <a href={staffLink(alert.session_id)} onClick={() => details.onOpenSession(alert.session_id!)}>안부 기록 보기</a>}
      {alert.status !== "resolved" && <button type="button" className="secondary" disabled={details.busy} onClick={details.onAdvance}>
        {alert.status === "new" ? "확인" : "조치 완료"}
      </button>}
    </div>}
  </article>;
}

export default function AlertInbox({ plans, domains, alerts, setAlerts, revision, onOpenSession }: {
  plans: SupportPlan[]; domains: DomainSpec[]; alerts: Alert[] | null;
  setAlerts: Dispatch<SetStateAction<Alert[] | null>>;
  revision: number; onOpenSession: (sessionId: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [completed, setCompleted] = useState(false);
  const queue = alerts?.filter((alert) => (alert.status === "resolved") === completed);

  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    async function load() {
      try {
        const current = await getAlerts(controller.signal);
        if (!controller.signal.aborted) setAlerts(current);
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(apiErrorMessage(error));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [revision, retry, saving, setAlerts]);

  // Saving a status stops the watch, so an older list cannot undo it.
  useEffect(() => saving ? undefined : watchAlerts(setAlerts), [saving, setAlerts]);

  async function advance(alert: Alert) {
    if (saving || loading || alert.status === "resolved") return;
    setSaving(true);
    setChangeError(null);
    setNotice("");
    try {
      const status = alert.status === "new" ? "acknowledged" : "resolved";
      const updated = await updateAlertStatus(alert.id, status);
      setAlerts((current) => current?.map((entry) => entry.id === updated.id ? updated : entry) ?? null);
      setNotice(`알림의 상태를 '${alertStatusLabels[updated.status]}'으로 저장했어요.`);
    } catch (error) {
      setChangeError(apiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return <section className="staff-inbox" aria-labelledby="staff-inbox">
    <div className="inbox-heading">
      <h2 id="staff-inbox">알림함</h2>
      <button type="button" className="secondary" disabled={saving || loading} onClick={() => {
        setChangeError(null);
        setRetry((value) => value + 1);
      }}>알림 새로고침</button>
    </div>
    {loading && <p role="status">알림을 불러오고 있어요…</p>}
    {loadError && <p role="alert">{loadError}</p>}
    {changeError && <p role="alert">{changeError}</p>}
    <div role="status">{notice}</div>
    <div className="inbox-filters" role="group" aria-label="알림 처리 상태">
      <button type="button" aria-pressed={!completed} onClick={() => setCompleted(false)}>처리할 알림</button>
      <button type="button" aria-pressed={completed} onClick={() => setCompleted(true)}>조치 완료</button>
    </div>
    {queue?.length === 0 && !loading && !loadError && <p className="staff-empty">{completed ? "조치를 마친 알림이 여기에 표시됩니다." : "현재 처리할 알림이 없습니다."}</p>}
    {severities.map((severity) => {
      const group = queue?.filter((alert) => alert.severity === severity) ?? [];
      if (group.length === 0) return null;
      return <div className="inbox-group" key={severity}>
        <h3>{severityLabels[severity]} {group.length}건</h3>
        <ul>
          {group.map((alert) => {
            const plan = plans.find((plan) => plan.client.id === alert.client_id);
            return <li key={alert.id}>
              <AlertCard alert={alert} domains={domains} details={{
                plan, alias: plan?.client.alias ?? alert.client_id,
                busy: saving || loading || loadError !== null,
                onAdvance: () => void advance(alert),
                onOpenSession,
              }} />
            </li>;
          })}
        </ul>
      </div>;
    })}
  </section>;
}
