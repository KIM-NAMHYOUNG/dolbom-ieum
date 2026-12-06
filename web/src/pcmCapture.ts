import type { Recording, RecordingAudio, RecordingOptions, RecordingSnapshot } from "./voice";

type SnapshotMessage = { type: "snapshot"; id: number; samples: Float32Array; version: number; heardSpeech: boolean; frames: number };
type Pending = { resolve: (value: SnapshotMessage) => void; reject: (error: unknown) => void; timer: number };
const sampleRate = 16_000;

function wav(samples: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  function word(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  }
  word(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); word(8, "WAVE");
  word(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 0x8000 : 0x7fff)), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function audio(message: SnapshotMessage): Promise<RecordingSnapshot> {
  if (!message.samples.length) throw new Error("마이크에서 소리가 들어오지 않았어요. 마이크 연결을 확인해 주세요.");
  const blob = wav(message.samples);
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  const audioKey = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
  return { blob, filename: "recording.wav", seconds: message.frames / sampleRate, audioKey };
}

export function preparePcmCapture(options: RecordingOptions): { start: (stream: MediaStream) => Promise<Recording>; close: () => void } | null {
  if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined" || !crypto.subtle) return null;
  let context: AudioContext;
  try { context = new AudioContext({ sampleRate, latencyHint: "interactive" }); }
  catch { return null; }
  if (!context.audioWorklet || context.sampleRate !== sampleRate) { void context.close(); return null; }
  // Resume during the original gesture while permission and module loading run.
  const resumed = context.resume();
  const loaded = context.audioWorklet.addModule(new URL("./pcm-capture.worklet.js?no-inline", import.meta.url).href);
  void resumed.catch(() => {}); void loaded.catch(() => {});
  function close() { if (context.state !== "closed") void context.close().catch(() => {}); }
  return {
    close,
    async start(stream) {
      await Promise.all([resumed, loaded]);
      options.signal?.throwIfAborted();
      if (context.state !== "running") throw new Error("PCM audio context did not start");
      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, "dolbom-pcm-capture", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers",
        processorOptions: { autoEndpoint: !!options.onQuiet },
      });
      const pending = new Map<number, Pending>();
      let requestId = 0;
      let version = 0;
      let heardSpeech = false;
      let analysed = false;
      let disposed = false;
      let stopping = false;
      let stopped: Promise<RecordingAudio> | null = null;
      const startedAt = performance.now();
      function stopTracks() {
        for (const track of stream.getTracks()) { track.removeEventListener("ended", interrupted); track.stop(); }
        source.disconnect();
      }
      function dispose(error: unknown = new DOMException("Cancelled", "AbortError")) {
        if (disposed) return;
        disposed = true;
        options.signal?.removeEventListener("abort", cancelled);
        stopTracks();
        node.disconnect(); node.port.onmessage = null;
        node.removeEventListener("processorerror", interrupted);
        for (const item of pending.values()) { window.clearTimeout(item.timer); item.reject(error); }
        pending.clear(); close();
      }
      function cancelled() { dispose(); }
      function interrupted() {
        if (disposed || stopping) return;
        const error = new Error("녹음이 중단됐어요. 마이크를 확인하고 다시 말씀해 주세요.");
        dispose(error); options.onInterrupted?.(error);
      }
      async function snapshot(): Promise<RecordingSnapshot> {
        if (disposed) throw new DOMException("Cancelled", "AbortError");
        const id = ++requestId;
        const message = await new Promise<SnapshotMessage>((resolve, reject) => {
          const timer = window.setTimeout(() => { pending.delete(id); reject(new Error("녹음 내용을 준비하지 못했어요. 다시 말씀해 주세요.")); }, 1500);
          pending.set(id, { resolve, reject, timer });
          node.port.postMessage({ type: "snapshot", id });
        });
        return audio(message);
      }
      node.port.onmessage = ({ data }: MessageEvent) => {
        if (disposed || !data || typeof data.type !== "string") return;
        analysed = true;
        if (data.type === "state") {
          heardSpeech = data.heardSpeech === true;
        } else if (data.type === "snapshot") {
          const item = pending.get(data.id);
          if (!item || !(data.samples instanceof Float32Array)) return;
          pending.delete(data.id); window.clearTimeout(item.timer);
          heardSpeech = data.heardSpeech;
          item.resolve(data as SnapshotMessage);
        } else if (data.type === "candidate") {
          version = data.version; heardSpeech = true;
          const candidateVersion = version;
          if (options.onCandidate && !stopping) {
            void snapshot().then((value) => {
              if (!disposed && !stopping && version === candidateVersion) options.onCandidate?.(value);
            }).catch(() => {});
          }
        } else if (data.type === "resumed") {
          version = data.version;
          options.onSpeechResumed?.();
        } else if (data.type === "quiet") {
          heardSpeech = true;
          if (!stopping) options.onQuiet?.();
        } else if (data.type === "limit") {
          if (!stopping) options.onLimit?.();
        }
      };
      options.signal?.addEventListener("abort", cancelled, { once: true });
      node.addEventListener("processorerror", interrupted);
      for (const track of stream.getTracks()) track.addEventListener("ended", interrupted);
      source.connect(node); node.connect(context.destination);
      return {
        startedAt,
        speechDetected: () => analysed ? heardSpeech : null,
        snapshot,
        cancel: cancelled,
        stop() {
          if (stopped) return stopped;
          stopping = true;
          // Ask the worker to flush, then stop the physical microphone immediately.
          stopped = snapshot().finally(() => dispose());
          stopTracks();
          return stopped;
        },
      };
    },
  };
}
