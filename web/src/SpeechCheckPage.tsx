import { useEffect, useRef, useState } from "react";
import { apiErrorMessage } from "./api";
import { getSpeechPrompts, scoreSpeech } from "./care-api";
import { report, summarize } from "./speechCheck";
import type { SpeechPrompt, SpeechResult, SpeechResults } from "./speechCheck";
import { NoSpeechError } from "./transcript";
import { errorMessage, startRecording, transcribe } from "./voice";
import type { Recording } from "./voice";
import "./care-tools.css";

type Step =
  | { kind: "idle" }
  | { kind: "starting" | "transcribing"; id: string }
  | { kind: "recording"; id: string; capture: Recording }
  | { kind: "checking"; id: string; heard: string; said: string; limited: boolean; busy: boolean };

const STORAGE_KEY = "dolbom-speech-check";

function stored(): SpeechResults {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as SpeechResults;
  } catch {
    return {};
  }
}

export default function SpeechCheckPage() {
  const [prompts, setPrompts] = useState<SpeechPrompt[]>([]);
  const [results, setResults] = useState(stored);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const leaving = useRef(new AbortController());

  useEffect(() => {
    const controller = leaving.current = new AbortController();
    getSpeechPrompts(controller.signal).then(setPrompts)
      .catch(reason => { if (!controller.signal.aborted) setError(apiErrorMessage(reason)); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const previous = document.title;
    document.title = "말투 측정 · 돌봄이음";
    return () => { document.title = previous; };
  }, []);

  function keep(next: SpeechResults) {
    setResults(next);
    setCopied(false);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
  async function record(id: string) {
    const { signal } = leaving.current;
    setError("");
    setStep({ kind: "starting", id });
    let capture: Recording | undefined;
    try {
      capture = await startRecording({
        signal,
        onLimit: () => { if (capture) void stop(id, capture, true); },
        onInterrupted: reason => {
          capture?.cancel();
          setError(reason.message);
          setStep({ kind: "idle" });
        },
      });
      if (signal.aborted) capture.cancel();
      else setStep({ kind: "recording", id, capture });
    } catch (reason) {
      if (signal.aborted) return;
      setError(errorMessage(reason));
      setStep({ kind: "idle" });
    }
  }
  async function stop(id: string, capture: Recording, limited = false) {
    const { signal } = leaving.current;
    setStep({ kind: "transcribing", id });
    let heard = "";
    try {
      heard = (await transcribe({ ...await capture.stop(), signal })).text;
    } catch (reason) {
      if (signal.aborted) return;
      if (!(reason instanceof NoSpeechError)) {
        setError(errorMessage(reason));
        setStep({ kind: "idle" });
        return;
      }
      setError("알아들은 말이 없습니다. 다시 녹음하거나, 하신 말씀을 적어 못 알아들은 것으로 남길 수 있습니다.");
    }
    setStep({ kind: "checking", id, heard, said: heard, limited, busy: false });
  }
  async function score(answer: Extract<Step, { kind: "checking" }>) {
    setStep({ ...answer, busy: true });
    setError("");
    try {
      const { heard, said } = answer;
      keep({ ...results, [answer.id]: { said, heard, ...await scoreSpeech(said, heard) } });
      setStep({ kind: "idle" });
    } catch (reason) {
      setError(apiErrorMessage(reason));
      setStep(answer);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(report({ prompts, results }));
      setCopied(true);
    } catch {
      setError("복사하지 못했습니다. 브라우저의 복사 권한을 확인해 주세요.");
    }
  }

  function action(id: string, result: SpeechResult | undefined) {
    if (step.kind === "recording" && step.id === id) return <button type="button" className="ct-danger" onClick={() => void stop(id, step.capture)}>녹음 끝내기</button>;
    if (step.kind === "starting" && step.id === id) return <p role="status">마이크를 준비하고 있습니다.</p>;
    if (step.kind === "transcribing" && step.id === id) return <p role="status">글로 옮기고 있습니다.</p>;
    if (step.kind === "checking" && step.id === id) return <>
      {step.limited && <p role="status">30초가 지나 녹음을 끝냈습니다. 30초 안에 하신 말씀만 적어 주세요.</p>}
      <p className="ct-muted">들린 말: {step.heard || "없음"}</p>
      <label>실제로 하신 말씀으로 고쳐 주세요
        <textarea rows={2} maxLength={500} value={step.said} readOnly={step.busy} onChange={event => setStep({ ...step, said: event.target.value })}/>
      </label>
      <div className="ct-actions">
        <button type="button" className="ct-primary" disabled={step.busy || !step.said.trim()} onClick={() => void score(step)}>점수 내기</button>
        <button type="button" className="ct-secondary" disabled={step.busy} onClick={() => void record(id)}>다시 녹음</button>
      </div>
    </>;
    return <>
      {result && <p>“{result.said}” <span className="ct-muted">오류율 {(result.cer * 100).toFixed(1)}% · 응급 의심 {result.caught ? "예" : "아니요"}</span></p>}
      <button type="button" className={result ? "ct-secondary" : "ct-primary"} disabled={step.kind !== "idle"} onClick={() => void record(id)}>{result ? "다시 녹음" : "녹음"}</button>
    </>;
  }

  const summary = summarize({ prompts, results });
  return <main className="care-tool ct-visit">
    <header><h1>말투 측정</h1>
      <p className="ct-muted">어르신이 평소 말로 답하면 얼마나 정확히 알아듣는지 잽니다. 문장을 읽어 달라고 하지 마세요.</p></header>
    <p className="ct-card">시작하기 전에 동의를 받아 주세요. 이름, 전화번호, 주소는 말하지 않습니다. 녹음은 저장하지 않고, 글로 옮긴 말은 이 브라우저에만 남습니다. AI 응급 확인이 켜져 있으면 그 글이 Claude로 갑니다.</p>
    <dl className="ct-counts">
      <div><dt>글자 오류율 평균</dt><dd>{summary.cer}</dd></div>
      <div><dt>응급 답을 알아챔</dt><dd>{summary.caught}</dd></div>
      <div><dt>일상 답을 응급으로 의심</dt><dd>{summary.falseAlarms}</dd></div>
    </dl>
    <div className="ct-row-head"><p>{prompts.length}개 중 {summary.done}개 잼</p>
      <button type="button" className="ct-secondary" disabled={!summary.done} onClick={() => void copy()}>{copied ? "복사됨" : "결과 복사"}</button>
      <button type="button" className="ct-secondary" disabled={!summary.done || step.kind !== "idle"}
        onClick={() => { if (window.confirm("잰 결과를 모두 지우고 새로 시작할까요?")) keep({}); }}>새로 시작</button></div>
    {error && <p role="alert">{error}</p>}
    <ol className="ct-questions">{prompts.map(({ id, ask, emergency }) => <li className="ct-card" key={id} data-done={Boolean(results[id]) || undefined}>
      <h2>{ask}</h2>
      {emergency && <p className="ct-muted">가정해서 묻는 질문입니다. 실제로 아프시면 바로 119에 전화하세요.</p>}
      {action(id, results[id])}
    </li>)}</ol>
  </main>;
}
