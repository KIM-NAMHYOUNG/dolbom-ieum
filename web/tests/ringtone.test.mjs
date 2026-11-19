import assert from "node:assert/strict";
import test from "node:test";
import { playIncomingRingtone } from "../src/ringtone.ts";

test("the double ring starts now, observes the call deadline and fades on answer", () => {
  const starts = [], stops = [], fades = [], disconnected = [];
  let samples, rate;
  const source = {
    connect() {}, disconnect() { disconnected.push("source"); },
    start(at) { starts.push(at); }, stop(at) { stops.push(at); },
  };
  const volume = {
    connect() {}, disconnect() { disconnected.push("volume"); },
    gain: { setTargetAtTime(value, at) { fades.push([value, at]); } },
  };
  const context = {
    currentTime: 2, destination: {},
    createBuffer(_channels, length, sampleRate) {
      samples = new Float32Array(length);
      rate = sampleRate;
      return { getChannelData: () => samples };
    },
    createBufferSource: () => source, createGain: () => volume,
  };
  const stop = playIncomingRingtone(context, 27);
  assert.equal(source.loop, true);
  assert.deepEqual(starts, [2]);
  assert.deepEqual(stops, [29]);
  const audible = (from, to) => samples.subarray(from * rate, to * rate).some((value) => Math.abs(value) > 0.01);
  assert.equal(audible(0, 0.1), true);
  assert.equal(audible(0.38, 0.49), false);
  assert.equal(audible(0.5, 0.6), true);
  assert.equal(audible(0.9, 3), false);
  assert.ok(samples.every((value) => Math.abs(value) < 0.11));
  context.currentTime = 2.2;
  stop();
  assert.deepEqual(fades, [[0, 2.2]]);
  assert.ok(stops.at(-1) >= 2.2 && stops.at(-1) <= 2.216);
  source.onended();
  assert.deepEqual(disconnected, ["source", "volume"]);
});
