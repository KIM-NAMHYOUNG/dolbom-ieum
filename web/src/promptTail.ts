export const maxPromptAnalysisBytes = 2 * 1024 * 1024;
const guardSeconds = 0.05;
const minimumTrimSeconds = 0.18;

type DecodedPrompt = Pick<AudioBuffer, "sampleRate" | "length" | "numberOfChannels" | "getChannelData">;

export function promptCutoff(buffer: DecodedPrompt): number | null {
  const { length, sampleRate, numberOfChannels } = buffer;
  const duration = length / sampleRate;
  if (!(duration > minimumTrimSeconds && duration <= 120)
    || numberOfChannels < 1 || numberOfChannels > 8) return null;

  // Include every channel. A quiet consonant in one channel can follow a long pause.
  let lastAudible = -1;
  for (let ch = 0; ch < numberOfChannels; ch++) {
    const samples = buffer.getChannelData(ch);
    if (samples.length !== length) return null;
    let peak = 0;
    for (let i = 0; i < length; i++) {
      const value = Math.abs(samples[i]);
      if (!Number.isFinite(value)) return null;
      if (value > peak) peak = value;
    }
    if (peak === 0) continue;
    const threshold = Math.min(0.00025, peak * 0.001);
    for (let i = length - 1; i > lastAudible; i--) {
      if (Math.abs(samples[i]) >= threshold) {
        lastAudible = i;
        break;
      }
    }
  }
  if (lastAudible < 0) return null;
  const cutoff = (lastAudible + 1) / sampleRate + guardSeconds;
  return duration - cutoff >= minimumTrimSeconds ? cutoff : null;
}

let decoder: OfflineAudioContext | undefined;

/** Call after assigning src with the complete encoded prompt. Playback never waits for analysis. */
export async function trimPromptTail(audio: HTMLAudioElement, bytes: ArrayBuffer, signal: AbortSignal): Promise<void> {
  const source = audio.getAttribute("src");
  if (!source || signal.aborted || !bytes.byteLength || bytes.byteLength > maxPromptAnalysisBytes
    || typeof OfflineAudioContext === "undefined") return;
  let decoded: AudioBuffer;
  let cutoff: number | null;
  try {
    decoder ??= new OfflineAudioContext(1, 1, 24_000);
    decoded = await decoder.decodeAudioData(bytes);
    if (signal.aborted || audio.ended || audio.getAttribute("src") !== source) return;
    cutoff = promptCutoff(decoded);
  } catch {
    return; // Unsupported formats and incomplete audio keep their ordinary playback.
  }
  if (cutoff === null) return;
  const decodedDuration = decoded.duration;
  const earliest = cutoff;
  const events = ["playing", "pause", "seeking", "seeked", "ratechange", "durationchange", "timeupdate", "emptied"];
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cleanup() {
    clearTimeout(timer);
    for (const event of events) audio.removeEventListener(event, check);
    audio.removeEventListener("ended", cleanup);
    audio.removeEventListener("error", cleanup);
    signal.removeEventListener("abort", cleanup);
  }
  function check() {
    clearTimeout(timer);
    if (signal.aborted || audio.ended || audio.getAttribute("src") !== source) { cleanup(); return; }
    if (audio.paused || audio.seeking || audio.loop || !(audio.playbackRate > 0)) return;
    const duration = audio.duration;
    if (!Number.isFinite(duration) || Math.abs(decodedDuration - duration) > 0.12) return;
    // Some MP3 containers count encoder padding in only one of the two clocks.
    const target = earliest + Math.max(0, duration - decodedDuration);
    const remaining = target - audio.currentTime;
    if (remaining > 0) {
      timer = setTimeout(check, Math.max(30, 1000 * remaining / audio.playbackRate));
      return;
    }
    if (duration - audio.currentTime < 0.02) return;
    const ranges = audio.seekable;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= audio.currentTime && ranges.end(i) >= duration - 0.01) {
        cleanup();
        try { audio.currentTime = duration; } catch { /* Natural end is still active. */ }
        return;
      }
    }
  }
  for (const event of events) audio.addEventListener(event, check);
  audio.addEventListener("ended", cleanup, { once: true });
  audio.addEventListener("error", cleanup, { once: true });
  signal.addEventListener("abort", cleanup, { once: true });
  check();
}
