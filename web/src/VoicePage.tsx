import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { playLocalKoreanSpeech } from "./deviceSpeech";
import { errorMessage, playSpeech, startRecording, synthesize, transcribe } from "./voice";
import type { Recording } from "./voice";

type LoopState =
  | { kind: "idle" }
  | { kind: "recording"; capture: "requesting" | Recording }
  | { kind: "transcribing" }
  | { kind: "speaking"; message: string }
  | { kind: "error"; message: string };

type Turn = {
  id: number;
  text: string;
  recordingSeconds: number;
  sttMs: number;
  ttsMs: number;
  totalMs: number;
};

const examples = ["오늘 식사는 잘 챙겨 드셨나요?", "요즘 밤에 잠은 잘 주무세요?", "지난주에 밖에 나가 보셨어요?"];
const idleBars = [0.28, 0.42, 0.22, 0.55, 0.34, 0.7, 0.4, 0.58, 0.26, 0.48, 0.72, 0.36, 0.6, 0.3, 0.5, 0.24, 0.44, 0.66, 0.32, 0.4, 0.22, 0.36];

function presentation(state: LoopState): { label: string; message: string; disabled: boolean } {
  switch (state.kind) {
    case "idle":
      return { label: "눌러서 말씀하기", message: "듣고 나면 방금 말씀을 다시 읽어 드려요.", disabled: false };
    case "recording":
      return state.capture === "requesting"
        ? { label: "마이크 준비 중", message: "마이크 사용을 허용해 주세요.", disabled: true }
        : { label: "눌러서 끝내기", message: "말씀을 마치면 버튼을 눌러 주세요.", disabled: false };
    case "transcribing":
      return { label: "말씀을 글로 옮기는 중", message: "잠시만 기다려 주세요.", disabled: true };
    case "speaking":
      return { label: "말씀을 다시 읽어 드려요", message: state.message, disabled: true };
    case "error":
      return { label: "눌러서 다시 말씀하기", message: state.message, disabled: false };
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function chip(state: LoopState) {
  switch (state.kind) {
    case "recording": return state.capture === "requesting" ? "마이크 준비 중" : "듣는 중";
    case "transcribing": return "글로 옮기는 중";
    case "speaking": return "응답 중";
    case "error": return "다시 시도";
    default: return "마이크 준비됨";
  }
}

function clock(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function VoicePage() {
  const [state, setState] = useState<LoopState>({ kind: "idle" });
  const [transcript, setTranscript] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [bars, setBars] = useState<number[]>(idleBars);
  const [elapsed, setElapsed] = useState(0);
  const [help, setHelp] = useState(false);
  const [example, setExample] = useState<string | null>(null);
  const captureRef = useRef<Recording | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const operationRef = useRef<AbortController | null>(null);
  const levels = useRef<number[]>(idleBars);

  useEffect(() => () => {
    operationRef.current?.abort();
    captureRef.current?.cancel();
    audioRef.current?.pause();
  }, []);

  useEffect(() => {
    if (state.kind !== "recording" || state.capture === "requesting") return;
    const started = state.capture.startedAt;
    const timer = window.setInterval(() => setElapsed(Math.max(0, Math.floor((performance.now() - started) / 1000))), 250);
    return () => window.clearInterval(timer);
  }, [state]);

  async function tap() {
    if (state.kind === "idle" || state.kind === "error") {
      const operation = new AbortController();
      operationRef.current = operation;
      setState({ kind: "recording", capture: "requesting" });
      setTranscript("");
      setElapsed(0);
      try {
        const capture = await startRecording({
          signal: operation.signal,
          onLevel: (level) => {
            levels.current = [...levels.current.slice(1), Math.max(0.12, level)];
            setBars(levels.current);
          },
        });
        if (operation.signal.aborted) { capture.cancel(); return; }
        captureRef.current = capture;
        setState({ kind: "recording", capture });
      } catch (error) {
        if (!operation.signal.aborted) setState({ kind: "error", message: errorMessage(error) });
      }
      return;
    }
    if (state.kind !== "recording" || state.capture === "requesting") return;
    const capture = state.capture;
    const operation = operationRef.current;
    const audio = audioRef.current;
    if (!operation || !audio) return;
    setState({ kind: "transcribing" });
    setBars(idleBars);
    try {
      const recording = await capture.stop();
      captureRef.current = null;
      if (operation.signal.aborted) return;
      const result = await transcribe({ ...recording, signal: operation.signal });
      setTranscript(result.text);
      if (result.text.length > 300) {
        throw new Error("말씀이 길어 읽어 드리지 못했습니다. 짧게 나누어 말씀해 주세요.");
      }
      setState({ kind: "speaking", message: "말씀하신 내용을 다시 읽어 드릴게요." });
      const speech = await synthesize({ text: result.text, signal: operation.signal });
      if (speech.blob) await playSpeech({
        audio,
        blob: speech.blob,
        signal: operation.signal,
        onBlocked: () => setState({ kind: "speaking", message: "아래 소리 재생 버튼(▶)을 눌러 주세요." }),
      });
      else await playLocalKoreanSpeech(result.text, operation.signal);
      if (operation.signal.aborted) return;
      const turn: Turn = {
        id: capture.startedAt,
        text: result.text,
        recordingSeconds: recording.seconds,
        sttMs: result.ms,
        ttsMs: speech.ms,
        totalMs: Math.round(performance.now() - capture.startedAt),
      };
      setTurns((previous) => [turn, ...previous].slice(0, 10));
      setState({ kind: "idle" });
    } catch (error) {
      captureRef.current?.cancel();
      captureRef.current = null;
      if (!operation.signal.aborted) setState({ kind: "error", message: errorMessage(error) });
    }
  }

  const view = presentation(state);
  const recording = state.kind === "recording" && state.capture !== "requesting";
  const live = state.kind === "error"
    ? state.message
    : transcript
      ? transcript
      : example && state.kind === "idle"
        ? example
        : state.kind === "recording"
          ? "듣고 있어요."
          : "마이크를 누르고 편하게 말씀해 주세요.";

  return <main className="voice-studio">
    <header className="home-head">
      <h1>음성 시험</h1>
      <a className="btn ghost" href="#/speech-check">말투 측정</a>
      <span className={"badge is-" + (state.kind === "error" ? "miss" : state.kind === "speaking" ? "ok" : state.kind === "idle" ? "draft" : "wait")}>● {chip(state)}</span>
    </header>
    <div className="voice-grid">
      <section className="panel voice-stage" aria-label="음성 테스트">
        <header>
          <h2>마이크</h2>
          <button type="button" className="btn ghost" aria-pressed={help} onClick={() => setHelp(value => !value)}>시간 안내</button>
        </header>
        {help && <p className="voice-help">인식·음성 생성은 서버 처리 시간입니다. 전체 시간에는 녹음과 재생도 포함됩니다.</p>}
        <div className="voice-center">
          <div className={"wave" + (recording ? " is-live" : "")} aria-hidden="true">
            {bars.map((size, index) => <i key={index} style={{ height: `${Math.round(10 + size * 54)}px` }} />)}
          </div>
          <p className="voice-live" role={state.kind === "error" ? "alert" : "status"} aria-live="polite">{live}</p>
          <div className="voice-action">
            <button type="button" className={"voice-mic" + (recording ? " is-live" : "")} disabled={view.disabled} aria-label={view.label} onClick={() => void tap()}>
              <Icon name={recording ? "phone-off" : "mic"} size={28} />
            </button>
            {recording && <time className="voice-elapsed">{clock(elapsed)}</time>}
          </div>
          {view.message !== live && <p className="voice-caption">{view.message}</p>}
        </div>
        <audio ref={audioRef} controls hidden={state.kind !== "speaking"} aria-label="말씀 다시 듣기" />
      </section>
      <section className="panel voice-log" aria-label="최근 음성 확인 기록">
        <header>
          <h2>최근 기록</h2>
          <span className="count">{turns.length} / 10</span>
        </header>
        {turns.length === 0 ? <div className="voice-empty">
          <i aria-hidden="true"><Icon name="mic" size={22} /></i>
          <strong>아직 시험 기록이 없어요</strong>
          <p>아래 문장을 따라 말해 보세요.</p>
          <div>{examples.map(text => <button type="button" key={text} aria-pressed={example === text} onClick={() => setExample(text)}>{text}</button>)}</div>
        </div> : <ol>
          {turns.map(turn => <li key={turn.id}>
            <p>{turn.text}</p>
            <small>{turn.recordingSeconds.toFixed(1)}초 녹음 · 인식 {turn.sttMs}ms · 음성 {turn.ttsMs}ms · 전체 {turn.totalMs}ms</small>
          </li>)}
        </ol>}
      </section>
    </div>
  </main>;
}
