export type Recording = {
  startedAt: number;
  stop: () => Promise<{ blob: Blob; filename: string; seconds: number }>;
  cancel: () => void;
};

type Transcript = { text: string; provider: string; ms: number };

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

export async function startRecording(): Promise<Recording> {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("이 브라우저는 음성 녹음을 지원하지 않습니다. 최신 Safari 또는 Chrome을 이용해 주세요.");
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("마이크를 사용할 수 없습니다. 보안 연결(HTTPS)로 접속해 주세요.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  try {
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4"].find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    let recordingError: Error | null = null;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener("error", () => {
      recordingError = new Error("녹음이 중단되었습니다. 마이크를 확인하고 다시 눌러 주세요.");
      stream.getTracks().forEach((track) => track.stop());
    });
    const finished = new Promise<void>((resolve) => {
      recorder.addEventListener("stop", () => resolve(), { once: true });
    });
    recorder.start();
    const startedAt = performance.now();
    return {
      startedAt,
      cancel() {
        if (recorder.state !== "inactive") recorder.stop();
        stream.getTracks().forEach((track) => track.stop());
      },
      async stop() {
        const seconds = (performance.now() - startedAt) / 1000;
        if (recorder.state !== "inactive") recorder.stop();
        stream.getTracks().forEach((track) => track.stop());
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
  const response = await checkResponse(await fetch("/api/voice/transcribe", {
    method: "POST", body, signal, credentials: "same-origin",
  }));
  const value: unknown = await response.json();
  if (
    typeof value !== "object" || value === null ||
    !("text" in value) || typeof value.text !== "string" ||
    !("provider" in value) || typeof value.provider !== "string" ||
    !("ms" in value) || typeof value.ms !== "number" ||
    !Number.isInteger(value.ms) || value.ms < 0
  ) {
    throw new Error("서버의 음성 인식 응답을 읽을 수 없습니다. 다시 눌러 주세요.");
  }
  return { text: value.text, provider: value.provider, ms: value.ms };
}

export async function synthesize({ text, signal }: { text: string; signal: AbortSignal }) {
  const response = await checkResponse(await fetch("/api/voice/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    credentials: "same-origin",
    signal,
  }));
  const elapsed = response.headers.get("X-Elapsed-Ms");
  const ms = elapsed === null ? NaN : Number(elapsed);
  if (!Number.isInteger(ms) || ms < 0) {
    throw new Error("서버의 음성 재생 응답을 읽을 수 없습니다. 다시 눌러 주세요.");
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
