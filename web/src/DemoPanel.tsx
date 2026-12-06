import { useEffect, useState } from "react";
import { apiErrorMessage, getDemoStatus, hasDemoChanged, resetDemo } from "./api";
import type { DemoStatus } from "./api";

export default function DemoPanel() {
  const [status, setStatus] = useState<DemoStatus | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [changed, setChanged] = useState(hasDemoChanged);
  useEffect(() => {
    const mark = () => setChanged(true);
    window.addEventListener("dolbom:demo-changed", mark);
    if (hasDemoChanged()) mark();
    return () => window.removeEventListener("dolbom:demo-changed", mark);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void getDemoStatus(controller.signal).then((status) => {
      if (!controller.signal.aborted) { setStatus(status); setError(null); }
    }).catch((reason) => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); });
    return () => controller.abort();
  }, [retry]);
  if (!changed && status && !status.enabled) return null;
  if (!changed && !status && !error) return null;
  async function reset() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await resetDemo();
      window.location.hash = "/staff";
      window.location.reload();
    } catch (reason) {
      setError(apiErrorMessage(reason)); setBusy(false);
    }
  }
  return <section aria-label="모의 시연 관리">
    <h2>모의 시연 관리</h2>
    {status && <p>{status.day} 기준의 가상 자료로 시연하고 있어요.</p>}
    {status?.reset_due && <p role="status">날짜가 바뀌었어요. 진행 중인 안부와 정리가 끝나면 새 시연 자료를 준비합니다.</p>}
    {status?.busy && <p>진행 중인 안부나 정리가 있어요. 모두 마친 뒤 시연을 다시 시작할 수 있어요.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="draft-actions">
      <button type="button" className="secondary" disabled={busy || changed} onClick={() => setRetry((n) => n + 1)}>시연 상태 확인</button>
      {!confirm ? <button type="button" className="secondary" disabled={busy || changed || !status || status.busy}
        onClick={() => setConfirm(true)}>시연 처음부터 다시 준비하기</button> : <div>
        <p>작성 중인 내용은 먼저 저장해 주세요. 새 가상 자료로 시연을 시작하며, 이전 시연의 기록 파일은 별도로 보관합니다.</p>
        <button type="button" className="secondary" disabled={busy || changed || status?.busy} onClick={() => void reset()}>{busy ? "새 시연을 준비하고 있어요…" : "새 가상 자료로 시작"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(false)}>준비 취소</button>
      </div>}
    </div>
  </section>;
}
