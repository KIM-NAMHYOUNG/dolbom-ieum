import { playSpeech, synthesize } from "./voice";
import { playLocalKoreanSpeech } from "./deviceSpeech";
import { voicePlayback } from "./api";
import { maxPromptAnalysisBytes, trimPromptTail } from "./promptTail";
import { trimWavLeadIn } from "./promptOnset";

type SpeechOptions = {
  audio: HTMLAudioElement;
  text: string;
  preparedId?: string;
  signal: AbortSignal;
  onBlocked: () => void;
  onPlaying: () => void;
};

const appendBytes = 64 * 1024;
const maxChunkBytes = 1024 * 1024;
const preparationTimeoutMs = 20_000;
const playbackStallMs = 5_000;
let streamRetryAt = 0;

export class SpeechPlaybackError extends Error {}
type AwaitSpeech = <T>(work: () => Promise<T>, signal: AbortSignal) => Promise<T>;

function abortReason(signal: AbortSignal): unknown {
  return signal.reason === undefined ? new DOMException("Cancelled", "AbortError") : signal.reason;
}

const awaitSpeech: AwaitSpeech = async (work, signal) => {
  signal.throwIfAborted();
  let rejectWait!: (error: unknown) => void;
  const cancelled = new Promise<never>((_resolve, reject) => { rejectWait = reject; });
  const aborted = () => rejectWait(abortReason(signal));
  signal.addEventListener("abort", aborted, { once: true });
  const timer = setTimeout(() => rejectWait(new SpeechPlaybackError(
    "음성 준비가 지연되고 있어요. 연결을 확인하고 다시 재생하거나 글로 답해 주세요.",
  )), preparationTimeoutMs);
  try {
    return await Promise.race([work(), cancelled]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", aborted);
  }
};

class StreamingUnavailable extends Error {}

function appendChunk(buffer: SourceBuffer, chunk: Uint8Array, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    function cleanup() {
      buffer.removeEventListener("updateend", finished);
      buffer.removeEventListener("error", failed);
      signal.removeEventListener("abort", aborted);
    }
    function finished() { cleanup(); resolve(); }
    function failed() { cleanup(); reject(new Error("음성을 재생하지 못했어요. 다시 시도해 주세요.")); }
    function aborted() { cleanup(); reject(new DOMException("Cancelled", "AbortError")); }
    if (signal.aborted) { aborted(); return; }
    buffer.addEventListener("updateend", finished, { once: true });
    buffer.addEventListener("error", failed, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
    try {
      buffer.appendBuffer(chunk.slice().buffer);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

async function playBuffered({ audio, text, preparedId, signal, onBlocked, onPlaying }: SpeechOptions): Promise<void> {
  signal.throwIfAborted();
  const { blob } = await awaitSpeech(() => synthesize({ text, preparedId, signal }), signal);
  signal.throwIfAborted();
  if (!blob) {
    try { await playLocalKoreanSpeech(text, signal, onPlaying); }
    catch (error) {
      signal.throwIfAborted();
      throw new SpeechPlaybackError(error instanceof Error ? error.message : "기기의 음성 읽기를 시작하지 못했어요.");
    }
    return;
  }
  const playable = await trimWavLeadIn(blob).catch(() => blob);
  signal.throwIfAborted();
  const playing = playSpeech({ audio, blob: playable, signal, onBlocked });
  checkPromptTail(audio, playable, signal);
  await playing;
}

function checkPromptTail(audio: HTMLAudioElement, encoded: Blob, signal: AbortSignal) {
  if (signal.aborted || !encoded.size || encoded.size > maxPromptAnalysisBytes) return;
  void encoded.arrayBuffer().then((bytes) => trimPromptTail(audio, bytes, signal)).catch(() => {
    // Playback continues to its natural end if the browser cannot analyze this format.
  });
}

async function playProgressively({ audio, text, preparedId, signal, onBlocked }: SpeechOptions): Promise<void> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  const resources: {
    buffer: SourceBuffer | null;
    reader: ReadableStreamDefaultReader<Uint8Array> | null;
  } = { buffer: null, reader: null };
  let settled = false;
  let finish: () => void = () => {};
  let fail: (error: unknown) => void = () => {};
  function ended() { finish(); }
  function failed() { fail(new Error("음성을 재생하지 못했어요. 다시 시도해 주세요.")); }
  function aborted() { fail(new DOMException("Cancelled", "AbortError")); }

  async function opened() {
    try {
      let buffer: SourceBuffer;
      try {
        buffer = source.addSourceBuffer("audio/mpeg");
        resources.buffer = buffer;
      } catch {
        throw new StreamingUnavailable();
      }
      const response = await awaitSpeech(() => fetch("/api/voice/stream", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, prepared_id: preparedId }), credentials: "same-origin", signal: controller.signal,
      }), controller.signal);
      controller.signal.throwIfAborted();
      if (response.status === 401) throw new Error("접속 암호를 확인한 뒤 다시 시도해 주세요.");
      if ([404, 405, 415, 501].includes(response.status)) {
        // The current server does not serve MP3 streams. Use /speak directly
        // on subsequent turns, while allowing a restarted server to change format.
        streamRetryAt = performance.now() + 5 * 60_000;
        throw new StreamingUnavailable();
      }
      if (!response.ok) throw new Error("음성을 준비하지 못했어요. 다시 시도해 주세요.");
      const mediaType = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
      if (mediaType !== "audio/mpeg" || !response.body) throw new StreamingUnavailable();
      const reader = response.body.getReader();
      resources.reader = reader;
      let received = false;
      let encoded: BlobPart[] | null = [];
      let encodedSize = 0;
      for (;;) {
        const { value, done } = await awaitSpeech(() => reader.read(), controller.signal);
        controller.signal.throwIfAborted();
        if (done) break;
        if (!value.length) continue;
        if (value.length > maxChunkBytes) throw new Error("음성 응답이 너무 커서 재생하지 못했어요.");
        encodedSize += value.length;
        if (encodedSize > maxPromptAnalysisBytes) encoded = null;
        encoded?.push(value.slice().buffer);
        // Wait for every append before reading again, keeping the pending byte queue bounded.
        for (let offset = 0; offset < value.length; offset += appendBytes) {
          await awaitSpeech(() => appendChunk(buffer, value.subarray(offset, offset + appendBytes), controller.signal), controller.signal);
          if (!received) {
            received = true;
            void audio.play().catch((error: unknown) => {
              if (controller.signal.aborted) return;
              if (error instanceof DOMException && error.name === "NotAllowedError") onBlocked();
              else fail(error);
            });
          }
        }
      }
      if (!received) throw new Error("생성된 음성이 없어요. 다시 시도해 주세요.");
      if (!controller.signal.aborted && source.readyState === "open") {
        source.endOfStream();
        if (encoded) checkPromptTail(audio, new Blob(encoded, { type: "audio/mpeg" }), controller.signal);
      }
    } catch (error) {
      fail(error);
    }
  }

  try {
    await new Promise<void>((resolve, reject) => {
      finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      fail = (error) => {
        if (settled) return;
        settled = true;
        controller.abort();
        reject(error);
      };
      signal.addEventListener("abort", aborted, { once: true });
      source.addEventListener("sourceopen", opened, { once: true });
      audio.addEventListener("ended", ended, { once: true });
      audio.addEventListener("error", failed, { once: true });
      if (signal.aborted) { aborted(); return; }
      audio.src = url;
      audio.load();
    });
  } finally {
    controller.abort();
    signal.removeEventListener("abort", aborted);
    source.removeEventListener("sourceopen", opened);
    audio.removeEventListener("ended", ended);
    audio.removeEventListener("error", failed);
    void resources.reader?.cancel().catch(() => {});
    const buffer = resources.buffer;
    if (source.readyState === "open" && buffer) {
      try {
        if (buffer.updating) buffer.abort();
        source.removeSourceBuffer(buffer);
      } catch {
        // Detaching the media element below also releases an already-closed source.
      }
    }
    if (audio.getAttribute("src") === url) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    URL.revokeObjectURL(url);
  }
}

export async function playStreamSpeech(options: SpeechOptions): Promise<void> {
  options.signal.throwIfAborted();
  const { audio } = options;
  const controller = new AbortController();
  let rejectPlayback!: (error: unknown) => void;
  const interrupted = new Promise<never>((_resolve, reject) => { rejectPlayback = reject; });
  function fail(error: unknown) {
    if (controller.signal.aborted) return;
    rejectPlayback(error);
    controller.abort(error);
  }
  const cancelled = () => fail(abortReason(options.signal));
  let started = false;
  let blocked = false;
  let paused = false;
  let waitingSince = performance.now();
  let progressSince = waitingSince;
  let lastTime = audio.currentTime;
  function resetProgress() {
    lastTime = audio.currentTime;
    progressSince = performance.now();
  }
  function playing() {
    started = true; blocked = false; paused = false; resetProgress();
    options.onPlaying();
  }
  function play() {
    const resumed = blocked || paused;
    blocked = false; paused = false; resetProgress();
    if (resumed) waitingSince = progressSince;
  }
  function pause() {
    // load()/src changes can emit pause before playback; that is not a user hold.
    if (!started) return;
    paused = true; resetProgress();
  }
  function autoplayBlocked() { blocked = true; resetProgress(); options.onBlocked(); }
  options.signal.addEventListener("abort", cancelled, { once: true });
  audio.addEventListener("playing", playing);
  audio.addEventListener("play", play);
  audio.addEventListener("pause", pause);
  const watchdog = setInterval(() => {
    const now = performance.now();
    if (blocked || paused || (started && audio.paused && !audio.ended)) {
      resetProgress(); waitingSince = now; return;
    }
    if (!started) {
      if (now - waitingSince >= preparationTimeoutMs) fail(new SpeechPlaybackError(
        "음성 재생을 시작하지 못했어요. 소리 출력을 확인하고 다시 재생하거나 글로 답해 주세요.",
      ));
      return;
    }
    if (audio.currentTime > lastTime + 0.001) { lastTime = audio.currentTime; progressSince = now; }
    else if (now - progressSince >= playbackStallMs) fail(new SpeechPlaybackError(
      "소리 재생이 멈췄어요. 기기의 소리 출력을 확인하고 다시 재생하거나 글로 답해 주세요.",
    ));
  }, 250);
  const local = { ...options, signal: controller.signal, onBlocked: autoplayBlocked, onPlaying: playing };
  const playback = (async () => {
    if (voicePlayback === "buffered" || performance.now() < streamRetryAt ||
      typeof MediaSource === "undefined" || !MediaSource.isTypeSupported("audio/mpeg")) {
      await playBuffered(local);
      return;
    }
    try {
      await playProgressively(local);
    } catch (error) {
      if (!(error instanceof StreamingUnavailable) || controller.signal.aborted) throw error;
      await playBuffered(local);
    }
  })();
  try {
    await Promise.race([playback, interrupted]);
  } finally {
    controller.abort();
    clearInterval(watchdog);
    options.signal.removeEventListener("abort", cancelled);
    audio.removeEventListener("playing", playing);
    audio.removeEventListener("play", play);
    audio.removeEventListener("pause", pause);
    // Release the old audio URL/source before a retry starts on the same element.
    await playback.catch(() => {});
  }
}
