import assert from "node:assert/strict";
import test from "node:test";
import { maxPromptAnalysisBytes, promptCutoff, trimPromptTail } from "../src/promptTail.ts";

function clip(...channels) {
  return {
    sampleRate: 1_000, length: channels[0].length, duration: channels[0].length / 1_000,
    numberOfChannels: channels.length, getChannelData: (i) => channels[i],
  };
}

test("only a verified terminal pause is skipped, including the softest channel ending and a guard", () => {
  const left = new Float32Array(2_000);
  left.fill(0.4, 20, 300);
  const right = new Float32Array(2_000);
  right.fill(0.00005, 1_300, 1_400);
  assert.equal(promptCutoff(clip(left, right)), 1.45);
  right.fill(0.00005, 1_900, 1_960);
  assert.equal(promptCutoff(clip(left, right)), null);
});

test("silence, short tails, corrupt samples and continuous noise keep the natural end", () => {
  const samples = new Float32Array(1_000);
  assert.equal(promptCutoff(clip(samples)), null);
  samples.fill(0.25, 0, 820);
  assert.equal(promptCutoff(clip(samples)), null);
  samples.fill(0.001);
  assert.equal(promptCutoff(clip(samples)), null);
  samples.fill(0); samples[150] = 0.3; samples[950] = NaN;
  assert.equal(promptCutoff(clip(samples)), null);
});

class Player extends EventTarget {
  source = "blob:one";
  paused = true;
  ended = false;
  seeking = false;
  loop = false;
  duration = 2;
  currentTime = 0;
  playbackRate = 1;
  seekable = { length: 1, start: () => 0, end: () => 2 };
  getAttribute() { return this.source; }
  tick(time) { this.currentTime = time; this.dispatchEvent(new Event("timeupdate")); }
}

test("end seek uses the playing media clock and requires contiguous seekable audio", async (t) => {
  const samples = new Float32Array(2_000); samples.fill(0.3, 100, 1_000);
  t.mock.method(globalThis, "setTimeout", () => 0);
  const existing = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class { async decodeAudioData() { return clip(samples); } };
  t.after(() => { if (existing) globalThis.OfflineAudioContext = existing; else delete globalThis.OfflineAudioContext; });
  const start = async (audio, signal) => trimPromptTail(audio, new ArrayBuffer(8), signal);
  const player = new Player();
  const controller = new AbortController();
  await start(player, controller.signal);
  player.tick(1.1);
  assert.equal(player.currentTime, 1.1); // paused
  player.paused = false;
  player.tick(0.8);
  assert.equal(player.currentTime, 0.8); // syllable still playing
  player.seekable = { length: 2, start: (i) => i === 0 ? 0 : 1.8, end: (i) => i === 0 ? 1.5 : 2 };
  player.tick(1.2);
  assert.equal(player.currentTime, 1.2); // gap before end
  player.seekable = { length: 1, start: () => 0, end: () => 2 };
  player.tick(1.21);
  assert.equal(player.currentTime, 2);
  for (const condition of ["aborted", "new-source", "different-duration", "oversize"]) {
    const other = new Player();
    const stop = new AbortController();
    await trimPromptTail(other, new ArrayBuffer(condition === "oversize" ? maxPromptAnalysisBytes + 1 : 8), stop.signal);
    if (condition === "aborted") stop.abort();
    if (condition === "new-source") other.source = "blob:next";
    if (condition === "different-duration") other.duration = 2.5;
    other.paused = false;
    other.tick(1.3);
    assert.equal(other.currentTime, 1.3, condition);
    stop.abort();
  }
});
