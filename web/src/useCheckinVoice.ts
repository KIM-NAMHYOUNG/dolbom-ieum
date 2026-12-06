import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, primeRecording, startRecording, transcribe } from "./voice";
import type { Recording, RecordingAudio, RecordingOptions, RecordingSnapshot } from "./voice";
import { playStreamSpeech, SpeechPlaybackError } from "./streamSpeech";
import { canAutoSendTranscript } from "./transcript";

type Phase =
  | { kind: "ready" | "preparing" | "speaking" | "blocked" | "permission" | "listening" | "transcribing" | "paused" | "reporting-silence" }
  | { kind: "recognized"; limited: boolean; needsReview: boolean }
  | { kind: "playback-error" | "capture-error"; message: string };
type StopReason = "quiet" | "manual" | "limit";
type Prompt = { key: string; text: string; preparedId?: string };
type Recognized = { text: string; autoSendAllowed: boolean; audioKey?: string };
type Candidate = {
  audioKey: string; controller: AbortController; promise: ReturnType<typeof transcribe>; allowPrepare: boolean;
};
type Options = {
  enabled: boolean;
  continuous: boolean;
  canReply: boolean;
  onNoResponse: () => Promise<boolean>;
  speculative?: boolean;
  onCandidateTranscript?: (candidate: { text: string; audioKey: string }) => void;
  onCandidateInvalidated?: () => void;
};

export function useCheckinVoice(prompt: Prompt | null, onTranscript: (result: Recognized) => void, options: Options) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const operationRef = useRef<AbortController | null>(null);
  const recordingRef = useRef<Recording | null>(null);
  const playbackRef = useRef<Promise<void> | null>(null);
  const playbackControllerRef = useRef<AbortController | null>(null);
  const activeRef = useRef(false);
  const autoAttemptRef = useRef<string | null>(null);
  const requestedMicRef = useRef<string | null>(null);
  const primedRef = useRef<{ controller: AbortController; start: () => Promise<Recording> } | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const callbacksRef = useRef({ onTranscript, ...options });
  const candidateRef = useRef<Candidate | null>(null);
  const [preview, setPreview] = useState<{ key: string; text: string } | null>(null);
  const retryRef = useRef<{ key: string; audio: RecordingAudio; reason: StopReason; speech: boolean } | null>(null);
  const [retryKey, setRetryKey] = useState<string | null>(null);
  callbacksRef.current = { onTranscript, ...options };
  const [playVersion, setPlayVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; phase: Phase } | null>(null);
  const promptKey = prompt?.key;
  const promptText = prompt?.text;
  const phase: Phase = !promptKey ? { kind: "ready" } : !options.enabled ? { kind: "paused" }
    : snapshot?.key === promptKey ? snapshot.phase : { kind: "preparing" };
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const idle = phase.kind === "ready" || phase.kind === "recognized" || "message" in phase;

  const invalidateCandidate = useCallback(() => {
    candidateRef.current?.controller.abort();
    candidateRef.current = null;
    setPreview(null);
    callbacksRef.current.onCandidateInvalidated?.();
  }, []);

  const cancelPrimed = useCallback(() => {
    primedRef.current?.controller.abort();
    primedRef.current = null;
  }, []);

  const release = useCallback(() => {
    activeRef.current = false;
    cancelPrimed();
    window.clearTimeout(timerRef.current);
    operationRef.current?.abort();
    operationRef.current = null;
    playbackControllerRef.current = null;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    audioRef.current?.pause();
    invalidateCandidate();
    retryRef.current = null;
    setRetryKey(null);
  }, [invalidateCandidate, cancelPrimed]);

  useEffect(() => {
    if (!options.continuous || !options.canReply) cancelPrimed();
  }, [options.continuous, options.canReply, cancelPrimed]);

  useEffect(() => {
    if (!options.speculative) callbacksRef.current.onCandidateInvalidated?.();
  }, [options.speculative]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!promptKey || !promptText || !audio || !options.enabled) return release;
    const controller = new AbortController();
    activeRef.current = true;
    autoAttemptRef.current = null;
    const setPhase = (phase: Phase) => setSnapshot({ key: promptKey, phase });
    if (requestedMicRef.current === promptKey) {
      requestedMicRef.current = null;
      autoAttemptRef.current = promptKey;
      void listen(true);
      return release;
    }
    operationRef.current = controller;
    playbackControllerRef.current = controller;
    setPhase({ kind: "preparing" });
    const previousPlayback = playbackRef.current;
    async function speak(target: HTMLAudioElement, text: string) {
      try {
        if (previousPlayback) await previousPlayback;
        if (controller.signal.aborted) return;
        await playStreamSpeech({
          audio: target, text, preparedId: prompt?.preparedId, signal: controller.signal,
          onPlaying: () => {
            if (controller.signal.aborted) return;
            setPhase({ kind: "speaking" });
            if (available() && callbacksRef.current.continuous && !primedRef.current) {
              const next = new AbortController();
              primedRef.current = { controller: next, start: primeRecording(captureOptions(next)) };
            }
          },
          onBlocked: () => { if (!controller.signal.aborted) { cancelPrimed(); setPhase({ kind: "blocked" }); } },
        });
        if (controller.signal.aborted) return;
        operationRef.current = null;
        if (available() && callbacksRef.current.continuous) {
          autoAttemptRef.current = promptKey!;
          void listen(true);
        } else {
          cancelPrimed();
          setPhase({ kind: "ready" });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          cancelPrimed();
          setPhase({ kind: "playback-error", message: error instanceof SpeechPlaybackError ? error.message
            : "질문을 소리로 들려드리지 못했어요. 화면의 글을 읽고 답해 주세요." });
        }
      } finally {
        if (operationRef.current === controller) operationRef.current = null;
        if (playbackControllerRef.current === controller) playbackControllerRef.current = null;
      }
    }
    playbackRef.current = speak(audio, promptText);
    return release;
  }, [promptKey, promptText, playVersion, options.enabled, release]);

  function available() {
    return activeRef.current && callbacksRef.current.enabled && callbacksRef.current.canReply && !document.hidden;
  }

  function prepareCandidate(snapshot: RecordingSnapshot) {
    if (!promptKey || !available()) return;
    if (candidateRef.current?.audioKey === snapshot.audioKey) return;
    invalidateCandidate();
    const controller = new AbortController();
    const candidate: Candidate = {
      audioKey: snapshot.audioKey, controller, allowPrepare: true,
      promise: transcribe({ ...snapshot, signal: controller.signal }),
    };
    candidateRef.current = candidate;
    void candidate.promise.then((result) => {
      const text = result.text;
      if (candidateRef.current !== candidate || controller.signal.aborted || !available()) return;
      setPreview({ key: promptKey, text });
      if (candidate.allowPrepare && callbacksRef.current.speculative
        && canAutoSendTranscript(result) && Array.from(text).length <= 500) {
        callbacksRef.current.onCandidateTranscript?.({ text, audioKey: candidate.audioKey });
      }
    }).catch(() => { /* A failed preview is surfaced only after actual endpoint completion. */ });
  }

  async function recognize(audio: RecordingAudio, reason: StopReason, speech: boolean, controller: AbortController, retry = false) {
    if (!promptKey) return;
    retryRef.current = { key: promptKey, audio, reason, speech };
    try {
      const candidate = !retry && audio.audioKey && candidateRef.current?.audioKey === audio.audioKey ? candidateRef.current : null;
      if (!candidate) invalidateCandidate();
      const result = await (candidate?.promise ?? transcribe({ ...audio, signal: controller.signal }));
      if (controller.signal.aborted || !available()) return;
      const autoSendAllowed = canAutoSendTranscript(result) && reason !== "limit" && speech;
      retryRef.current = null; setRetryKey(null);
      if (candidateRef.current === candidate) candidateRef.current = null;
      setPreview(null);
      setSnapshot({ key: promptKey, phase: { kind: "recognized", limited: reason === "limit", needsReview: result.needsReview } });
      callbacksRef.current.onTranscript({ text: result.text, autoSendAllowed, audioKey: autoSendAllowed ? audio.audioKey : undefined });
    } catch (error) {
      if (!controller.signal.aborted) {
        invalidateCandidate();
        setRetryKey(promptKey);
        setSnapshot({ key: promptKey, phase: { kind: "capture-error", message: errorMessage(error) } });
      }
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
    }
  }

  async function reportSilence() {
    if (!promptKey || !available()) return;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    operationRef.current?.abort();
    operationRef.current = null;
    invalidateCandidate();
    retryRef.current = null; setRetryKey(null);
    setSnapshot({ key: promptKey, phase: { kind: "reporting-silence" } });
    const sent = await callbacksRef.current.onNoResponse();
    if (!sent && activeRef.current) {
      setSnapshot({ key: promptKey, phase: { kind: "capture-error", message: "응답 상태를 전하지 못했어요. 다시 말씀하거나 글로 이어가 주세요." } });
    }
  }

  async function finish(reason: StopReason) {
    const controller = operationRef.current;
    const capture = recordingRef.current;
    if (!promptKey || !controller || !capture || !available()) return;
    window.clearTimeout(timerRef.current);
    const speech = capture.speechDetected();
    if (reason === "limit" && speech !== true) {
      if (speech === false) { await reportSilence(); return; }
      release();
      setSnapshot({ key: promptKey, phase: { kind: "capture-error", message: "마이크에서 소리가 들어오지 않았어요. 마이크 연결을 확인하거나 글로 이어가 주세요." } });
      return;
    }
    if (speech !== true) invalidateCandidate();
    recordingRef.current = null;
    if (reason === "limit") {
      if (candidateRef.current) candidateRef.current.allowPrepare = false;
      callbacksRef.current.onCandidateInvalidated?.();
    }
    setSnapshot({ key: promptKey, phase: { kind: "transcribing" } });
    try {
      const recording = await capture.stop();
      if (controller.signal.aborted) return;
      await recognize(recording, reason, speech === true, controller);
    } catch (error) {
      if (!controller.signal.aborted) {
        setSnapshot({ key: promptKey, phase: { kind: "capture-error", message: errorMessage(error) } });
      }
    } finally {
      if (operationRef.current === controller) operationRef.current = null;
    }
  }

  function captureOptions(controller: AbortController): RecordingOptions & { signal: AbortSignal } {
    return {
      signal: controller.signal, onQuiet: () => void finish("quiet"), onLimit: () => void finish("limit"),
      onCandidate: prepareCandidate, onSpeechResumed: invalidateCandidate,
      onInterrupted: (error) => {
        if (!promptKey || operationRef.current !== controller) return;
        release();
        setSnapshot({ key: promptKey, phase: { kind: "capture-error", message: error.message } });
      },
    };
  }

  async function listen(beginTurn = false) {
    if (!promptKey || !callbacksRef.current.enabled || !callbacksRef.current.canReply || document.hidden
      || operationRef.current || !(beginTurn || phaseRef.current.kind === "ready" || phaseRef.current.kind === "recognized" || "message" in phaseRef.current)) return;
    window.clearTimeout(timerRef.current);
    invalidateCandidate();
    retryRef.current = null; setRetryKey(null);
    activeRef.current = true;
    const primed = primedRef.current;
    primedRef.current = null;
    const controller = primed?.controller ?? new AbortController();
    operationRef.current = controller;
    setSnapshot({ key: promptKey, phase: { kind: "permission" } });
    const openingTimer = window.setTimeout(() => {
      if (operationRef.current !== controller) return;
      controller.abort();
      operationRef.current = null;
      setSnapshot({ key: promptKey, phase: { kind: "capture-error",
        message: "마이크가 아직 연결되지 않았어요. 주소창의 마이크 권한을 확인하거나 글로 이어가 주세요." } });
    }, 15_000);
    try {
      const capture = await (primed ? primed.start() : startRecording(captureOptions(controller)));
      if (controller.signal.aborted || !available()) { capture.cancel(); return; }
      recordingRef.current = capture;
      setSnapshot({ key: promptKey, phase: { kind: "listening" } });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (operationRef.current === controller) operationRef.current = null;
      setSnapshot({ key: promptKey, phase: { kind: "capture-error", message: errorMessage(error) } });
    } finally {
      window.clearTimeout(openingTimer);
    }
  }

  useEffect(() => {
    if (phase.kind !== "ready" || !options.enabled || !options.continuous || !options.canReply
      || !promptKey || operationRef.current || document.hidden || autoAttemptRef.current === promptKey) return;
    autoAttemptRef.current = promptKey;
    void listen();
  }, [phase.kind, promptKey, options.enabled, options.continuous, options.canReply]);

  useEffect(() => {
    if (!options.enabled || !options.canReply || phase.kind !== "listening" || document.hidden) return;
    timerRef.current = window.setTimeout(() => {
      if (!available()) return;
      if (phaseRef.current.kind === "listening") void finish("limit");
    }, 30_000);
    return () => window.clearTimeout(timerRef.current);
  }, [phase.kind, promptKey, options.enabled, options.canReply]);

  return {
    audioRef, phase, idle, listen, release,
    previewText: preview?.key === promptKey && options.enabled ? preview?.text ?? "" : "",
    interruptAndListen: () => {
      if (!promptKey || !available() || !playbackControllerRef.current
        || playbackControllerRef.current !== operationRef.current) return;
      playbackControllerRef.current.abort();
      playbackControllerRef.current = null;
      operationRef.current = null;
      autoAttemptRef.current = promptKey;
      void listen(true);
    },
    requestMic: (key: string) => { requestedMicRef.current = key; },
    canRetryTranscription: phase.kind === "capture-error" && retryKey === promptKey && options.enabled && options.canReply,
    retryTranscription: async () => {
      const saved = retryRef.current;
      if (!saved || saved.key !== promptKey || !available() || operationRef.current) return;
      const controller = new AbortController();
      operationRef.current = controller;
      setSnapshot({ key: saved.key, phase: { kind: "transcribing" } });
      await recognize(saved.audio, saved.reason, saved.speech, controller, true);
    },
    stop: () => void finish("manual"),
    replay: () => {
      if (!promptKey || !idle || operationRef.current) return;
      window.clearTimeout(timerRef.current);
      activeRef.current = true;
      setSnapshot({ key: promptKey, phase: { kind: "preparing" } });
      setPlayVersion((value) => value + 1);
    },
  };
}

