import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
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

function presentation(state: LoopState): { label: string; message: string; disabled: boolean } {
  switch (state.kind) {
    case "idle":
      return { label: "눌러서 말씀하기", message: "버튼을 누르고 편하게 말씀해 주세요.", disabled: false };
    case "recording":
      return state.capture === "requesting"
        ? { label: "마이크 준비 중", message: "마이크 사용을 허용해 주세요.", disabled: true }
        : { label: "다 말했어요 · 눌러서 끝내기", message: "듣고 있어요. 말씀을 마치면 버튼을 눌러 주세요.", disabled: false };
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

export default function VoicePage() {
  const [state, setState] = useState<LoopState>({ kind: "idle" });
  const [transcript, setTranscript] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const captureRef = useRef<Recording | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const operationRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    operationRef.current?.abort();
    captureRef.current?.cancel();
    audioRef.current?.pause();
  }, []);

  async function tap() {
    if (state.kind === "idle" || state.kind === "error") {
      const operation = new AbortController();
      operationRef.current = operation;
      setState({ kind: "recording", capture: "requesting" });
      setTranscript("");
      try {
        const capture = await startRecording();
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
    try {
      const recording = await capture.stop();
      captureRef.current = null;
      if (operation.signal.aborted) return;
      const result = await transcribe({ ...recording, signal: operation.signal });
      setTranscript(result.text);
      if (!result.text.trim()) throw new Error("말씀을 알아듣지 못했습니다. 다시 말씀해 주세요.");
      if (result.text.length > 300) {
        throw new Error("말씀이 길어 읽어 드리지 못했습니다. 짧게 나누어 말씀해 주세요.");
      }
      setState({ kind: "speaking", message: "말씀하신 내용을 다시 읽어 드릴게요." });
      const speech = await synthesize({ text: result.text, signal: operation.signal });
      await playSpeech({
        audio,
        blob: speech.blob,
        signal: operation.signal,
        onBlocked: () => setState({ kind: "speaking", message: "아래 소리 재생 버튼(▶)을 눌러 주세요." }),
      });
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
  return (
    <main className="voice-test-page">
      <header>
        <h1>음성 시험</h1>
        <p>버튼을 누르고 편하게 말씀해 주세요.</p>
      </header>
      <div className="voice-column">
        <div className="voice-mic-ring">
          <button
            type="button"
            className={"voice-mic" + (state.kind === "recording" ? " is-live" : "")}
            disabled={view.disabled}
            onClick={() => void tap()}
          >
            <Icon name="mic" size={32} />
            <span className="sr-only">{view.label}</span>
          </button>
        </div>
        <p role={state.kind === "error" ? "alert" : "status"} aria-live="polite" className="voice-hint">
          {view.message}
        </p>
        <div className="voice-chat" aria-live="polite">
          {transcript
            ? <p className="voice-bubble mine">{transcript}</p>
            : <p className="voice-bubble theirs">말씀하시면 여기에 글로 나타나요.</p>}
          {state.kind === "speaking" && <p className="voice-bubble theirs">{state.message}</p>}
        </div>
        <audio ref={audioRef} controls hidden={state.kind !== "speaking"} aria-label="말씀 다시 듣기" />
        <section className="voice-log" aria-label="최근 음성 확인 기록">
          <div className="voice-log-head">
            <h2>최근 기록</h2>
            <span>{turns.length} / 10</span>
          </div>
          {turns.length === 0 ? <p className="voice-empty">아직 기록이 없어요. 버튼을 눌러 한 마디 남겨 보세요.</p> : (
            <ol className="turns">
              {turns.map((turn) => (
                <li key={turn.id}>
                  <p>{turn.text}</p>
                  <dl>
                    <div><dt>녹음</dt><dd>{turn.recordingSeconds.toFixed(1)} 초</dd></div>
                    <div><dt>인식</dt><dd>{turn.sttMs} ms</dd></div>
                    <div><dt>음성</dt><dd>{turn.ttsMs} ms</dd></div>
                    <div><dt>전체</dt><dd>{turn.totalMs} ms</dd></div>
                  </dl>
                </li>
              ))}
            </ol>
          )}
          <p className="voice-footnote">
            <abbr title="인식·음성 생성은 서버 처리 시간입니다. 전체 시간에는 녹음과 재생도 포함됩니다.">시간 안내</abbr>
          </p>
        </section>
      </div>
    </main>
  );
}
