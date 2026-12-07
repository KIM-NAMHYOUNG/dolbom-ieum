import { useEffect, useState } from "react";
import { getTodayTip } from "./care-api";

type Today = Awaited<ReturnType<typeof getTodayTip>>;

export default function TodayTip({ clientId }: { clientId: string }) {
  const [today, setToday] = useState<Today | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setToday(null);
    getTodayTip(clientId, controller.signal).then(
      value => { if (!controller.signal.aborted) setToday(value); },
      () => undefined, // The call still works without the tip.
    );
    return () => controller.abort();
  }, [clientId]);
  if (!today?.tip) return null;
  const { tip, source, url } = today;
  return <section className="today-tip" aria-labelledby="today-tip-title">
    <h2 id="today-tip-title">오늘의 복지 안내</h2>
    <h3>{tip.name}</h3>
    <p>{tip.say}</p>
    <dl>
      <div><dt>받을 수 있는 분</dt><dd>{tip.who}</dd></div>
      <div><dt>비용</dt><dd>{tip.cost}</dd></div>
      <div><dt>문의할 곳</dt><dd>{tip.contact}</dd></div>
    </dl>
    <small>받으실 수 있는지는 담당자가 확인해 드립니다. 출처 <a href={url} target="_blank" rel="noreferrer">{source}</a> {tip.page}쪽</small>
  </section>;
}
