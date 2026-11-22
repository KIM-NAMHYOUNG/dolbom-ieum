import { preparePcmCapture } from "./pcmCapture";
import { request } from "./api";
import { parseTranscript, type Transcript } from "./transcript";

export type RecordingAudio = { blob: Blob; filename: string; seconds: number; audioKey?: string };
export type RecordingSnapshot = RecordingAudio & { audioKey: string };
export type Recording = {
  startedAt: number;
  speechDetected: () => boolean | null;
  stop: () => Promise<RecordingAudio>;
  snapshot?: () => Promise<RecordingSnapshot>;
  cancel: () => void;
};

export type RecordingOptions = {
  signal?: AbortSignal;
  onQuiet?: () => void;
  onInterrupted?: (error: Error) => void;
  onCandidate?: (snapshot: RecordingSnapshot) => void;
  onSpeechResumed?: () => void;
  onLimit?: () => void;
  onLevel?: (level: number) => void;
};

function startLevelMeter(stream: MediaStream, onLevel?: (level: number) => void) {
  if (!onLevel || typeof AudioContext === "undefined") return () => {};
  try {
    const context = new AudioContext();
    void context.resume().catch(() => {});
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += value * value;
      onLevel(Math.min(1, Math.sqrt(sum / samples.length) / 0.08));
    }, 80);
    return () => {
      window.clearInterval(timer);
      source.disconnect();
      void context.close().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

async function checkResponse(response: Response): Promise<Response> {
  if (response.status === 401) {
    throw new Error("접속 암호가 맞지 않습니다. 페이지를 새로 열어 암호를 확인해 주세요.");
  }
  if (!response.ok) {
    throw new Error("서버에서 처리하지 못했습니다. 잠시 후 다시 눌러 주세요.");
  }
  return response;
}

const DEVICE_ERRORS: Record<string, string> = {
  NotAllowedError: "마이크 사용이 허용되지 않았습니다. 브라우저 설정에서 마이크를 허용해 주세요.",
  NotFoundError: "마이크를 찾지 못했습니다. 태블릿 마이크가 켜져 있는지 확인해 주세요.",
  NotReadableError: "다른 앱이 마이크를 쓰고 있습니다. 그 앱을 닫고 다시 눌러 주세요.",
};

export function errorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    return DEVICE_ERRORS[error.name] ?? "마이크를 쓸 수 없습니다. 다시 눌러 주세요.";
  }
  if (error instanceof TypeError) {
    return "인터넷이나 서버에 연결되지 않았습니다. 연결을 확인하고 다시 눌러 주세요.";
  }
  return error instanceof Error ? error.message : "오류가 생겼습니다. 다시 눌러 주세요.";
}

function prepareSilenceMonitor(onQuiet: () => void) {
  if (typeof AudioContext === "undefined") return null;
  try {
    const context = new AudioContext();
    // Resume while still handling the button gesture, before waiting for microphone permission.
    void context.resume().catch(() => {});
    let source: MediaStreamAudioSourceNode | null = null;
    let frame = 0;
    let heardSpeech = false;
    let analysed = false;
    return {
      start(stream: MediaStream) {
        try {
          source = context.createMediaStreamSource(stream);
          const analyser = context.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          const samples = new Float32Array(analyser.fftSize);
          let soundStart: number | null = null;
          let lastSound = 0;
          let noiseFloor = 0.003;
          function check(now: number) {
            if (context.state === "running") {
              analysed = true;
              analyser.getFloatTimeDomainData(samples);
              const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
              const threshold = Math.max(heardSpeech ? 0.0035 : 0.006, noiseFloor * (heardSpeech ? 1.5 : 2.4));
              if (rms >= threshold) {
                soundStart ??= now;
                if (now - soundStart >= 72) heardSpeech = true;
                lastSound = now;
              } else {
                noiseFloor += (rms - noiseFloor) * 0.08;
                soundStart = null;
                if (heardSpeech && now - lastSound >= 1050) { onQuiet(); return; }
              }
            }
            frame = requestAnimationFrame(check);
          }
          frame = requestAnimationFrame(check);
        } catch {
          // The button still stops recording if analyser setup is unavailable.
        }
      },
      speechDetected() { return analysed ? heardSpeech : null; },
      close() {
        cancelAnimationFrame(frame);
        source?.disconnect();
        if (context.state !== "closed") void context.close().catch(() => {});
      },
    };
  } catch {
    return null;
  }
}

// Open the device and load the worklet ahead of the turn. Keep its audio track
// muted and disconnected from the recorder until the prompt has finished.
export function primeRecording(options: RecordingOptions & { signal: AbortSignal }): () => Promise<Recording> {
  let begin!: () => void;
  const turnStart = new Promise<void>((resolve) => { begin = resolve; });
  options.signal.addEventListener("abort", begin, { once: true });
  const recording = startRecording(options, turnStart).finally(() => options.signal.removeEventListener("abort", begin));
  // Permission can be denied while the question is still playing. Report it
  // when the listening turn begins, without interrupting the spoken question.
  void recording.catch(() => {});
  return () => { begin(); return recording; };
}

export async function startRecording(options: RecordingOptions = {}, turnStart?: Promise<void>): Promise<Recording> {
  const pcm = preparePcmCapture(options);
  if (!pcm && typeof MediaRecorder === "undefined") {
    throw new Error("이 브라우저는 음성 녹음을 지원하지 않습니다. 최신 Safari 또는 Chrome을 이용해 주세요.");
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    pcm?.close();
    throw new Error("마이크를 사용할 수 없습니다. 보안 연결(HTTPS)로 접속해 주세요.");
  }
  let monitor = !pcm && options.onQuiet ? prepareSilenceMonitor(options.onQuiet) : null;
  function closeMonitor() { monitor?.close(); }
  let acquiredStream: MediaStream | null = null;
  function abortSetup() {
    closeMonitor();
    pcm?.close();
    acquiredStream?.getTracks().forEach((track) => track.stop());
  }
  options.signal?.addEventListener("abort", abortSetup, { once: true });
  let stream: MediaStream;
  try {
    options.signal?.throwIfAborted();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    acquiredStream = stream;
  } catch (error) {
    options.signal?.removeEventListener("abort", abortSetup);
    closeMonitor();
    pcm?.close();
    throw error;
  }
  try {
    options.signal?.throwIfAborted();
    if (turnStart) {
      for (const track of stream.getAudioTracks()) track.enabled = false;
      await turnStart;
      options.signal?.throwIfAborted();
      for (const track of stream.getAudioTracks()) track.enabled = true;
    }
    if (pcm) {
      try {
        const capture = await pcm.start(stream);
        const stopMeter = startLevelMeter(stream, options.onLevel);
        options.signal?.removeEventListener("abort", abortSetup);
        return {
          ...capture,
          cancel() { stopMeter(); capture.cancel(); },
          async stop() { stopMeter(); return capture.stop(); },
        };
      }
      catch (error) {
        pcm.close();
        options.signal?.throwIfAborted();
        if (typeof MediaRecorder === "undefined") throw error;
      }
    }
    // The recorder fallback waits for the same final pause as the PCM path.
    monitor ??= options.onQuiet ? prepareSilenceMonitor(options.onQuiet) : null;
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4"].find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    let recordingError: Error | null = null;
    let stopMeter = () => {};
    function interrupted() {
      if (recordingError) return;
      recordingError = new Error("녹음이 중단됐어요. 마이크를 확인하고 다시 말씀해 주세요.");
      options.onInterrupted?.(recordingError);
    }
    function cleanup() {
      stopMeter();
      options.signal?.removeEventListener("abort", abortSetup);
      closeMonitor();
      for (const track of stream.getTracks()) {
        track.removeEventListener("ended", interrupted);
        track.stop();
      }
    }
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener("error", () => {
      interrupted();
      cleanup();
    });
    for (const track of stream.getTracks()) track.addEventListener("ended", interrupted);
    const finished = new Promise<void>((resolve) => {
      recorder.addEventListener("stop", () => resolve(), { once: true });
    });
    recorder.start();
    const startedAt = performance.now();
    monitor?.start(stream);
    stopMeter = startLevelMeter(stream, options.onLevel);
    return {
      startedAt,
      speechDetected: () => monitor?.speechDetected() ?? null,
      cancel() {
        if (recorder.state !== "inactive") recorder.stop();
        cleanup();
      },
      async stop() {
        const seconds = (performance.now() - startedAt) / 1000;
        if (recorder.state !== "inactive") recorder.stop();
        cleanup();
        await finished;
        if (recordingError) throw recordingError;
        const actualType = recorder.mimeType || chunks[0]?.type || "application/octet-stream";
        const extensions: Record<string, string> = {
          "audio/webm": "webm",
          "video/webm": "webm",
          "audio/mp4": "m4a",
          "video/mp4": "mp4",
          "audio/ogg": "ogg",
          "audio/wav": "wav",
          "audio/mpeg": "mp3",
        };
        const extension = extensions[actualType.split(";")[0]] || "bin";
        const blob = new Blob(chunks, { type: actualType });
        if (!blob.size) throw new Error("녹음된 소리가 없습니다. 다시 말씀해 주세요.");
        return { blob, filename: `recording.${extension}`, seconds };
      },
    };
  } catch (error) {
    options.signal?.removeEventListener("abort", abortSetup);
    closeMonitor();
    pcm?.close();
    stream.getTracks().forEach((track) => track.stop());
    throw error;
  }
}

export async function transcribe({
  blob,
  filename,
  signal,
}: {
  blob: Blob;
  filename: string;
  signal: AbortSignal;
}): Promise<Transcript> {
  const body = new FormData();
  body.append("audio", blob, filename);
  return request({
    path: "/api/voice/transcribe", method: "POST", body, signal, timeoutMs: 15_000, parse: parseTranscript,
    errorMessages: {
      400: "녹음된 소리가 없어요. 마이크를 확인하고 다시 말씀해 주세요.",
      413: "녹음이 너무 길어요. 짧게 나누어 말씀해 주세요.",
      502: "서버에서 녹음을 글로 옮기지 못했어요. 잠시 후 다시 시도해 주세요.",
      503: "음성 인식 서버를 사용할 수 없어요. 담당자에게 연결 상태를 확인해 주세요.",
    },
  });
}

export async function synthesize({ text, preparedId, signal }: { text: string; preparedId?: string; signal: AbortSignal }) {
  const response = await checkResponse(await fetch("/api/voice/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, prepared_id: preparedId }),
    credentials: "same-origin",
    signal,
  }));
  const elapsed = response.headers.get("X-Elapsed-Ms");
  const ms = elapsed === null ? NaN : Number(elapsed);
  if (!Number.isInteger(ms) || ms < 0) {
    throw new Error("서버의 음성 재생 응답을 읽을 수 없습니다. 다시 눌러 주세요.");
  }
  if (response.headers.get("X-Provider") === "fake") {
    await response.body?.cancel();
    return { blob: null, ms };
  }
  return { blob: await response.blob(), ms };
}

export async function playSpeech({
  audio, blob, signal, onBlocked,
}: {
  audio: HTMLAudioElement;
  blob: Blob;
  signal: AbortSignal;
  onBlocked: () => void;
}): Promise<void> {
  const url = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      function cleanup() {
        audio.removeEventListener("ended", ended);
        audio.removeEventListener("error", failed);
        signal.removeEventListener("abort", aborted);
      }
      function ended() { cleanup(); resolve(); }
      function failed() { cleanup(); reject(new Error("소리를 재생하지 못했습니다. 다시 눌러 주세요.")); }
      function aborted() { cleanup(); reject(new DOMException("Cancelled", "AbortError")); }
      audio.addEventListener("ended", ended, { once: true });
      audio.addEventListener("error", failed, { once: true });
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) { aborted(); return; }
      audio.src = url;
      void audio.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "NotAllowedError") {
          onBlocked();
        } else {
          failed();
        }
      });
    });
  } finally {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}
