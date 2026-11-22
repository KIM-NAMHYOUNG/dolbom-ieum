import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../src/pcm-capture.worklet.js", import.meta.url), "utf8");
const sampleRate = 16_000;
const blockSize = 128;
const seconds = (frames) => frames / sampleRate;
const tone = (amplitude, hz) => (frame) => amplitude * Math.sin(2 * Math.PI * hz * seconds(frame));
const fan = tone(0.008, 125);
const spoken = tone(0.06, 250);
const soft = tone(0.006, 1600);

function capture() {
  const events = [];
  let frame = 0;
  let Processor;
  vm.runInNewContext(source, {
    sampleRate, Float32Array,
    AudioWorkletProcessor: class {
      port = { postMessage: (message) => events.push({ ...message, frame }) };
    },
    registerProcessor(_name, cls) { Processor = cls; },
  });
  const processor = new Processor({ processorOptions: { autoEndpoint: true } });
  return {
    events,
    feed(duration, signal) {
      for (let n = 0; n < Math.ceil(duration * sampleRate / blockSize); n++) {
        const input = Float32Array.from({ length: blockSize }, (_, i) => signal(frame + i));
        frame += blockSize;
        processor.process([[input]], []);
      }
    },
    snapshot() {
      processor.port.onmessage({ data: { type: "snapshot", id: 1 } });
      return events.at(-1).samples;
    },
  };
}

test("steady room tone after an answer reaches the endpoint", () => {
  const p = capture();
  p.feed(0.48, fan);
  p.feed(0.48, (i) => fan(i) + spoken(i));
  p.feed(2, fan);
  assert.deepEqual(p.events.filter((e) => ["candidate", "quiet"].includes(e.type))
    .map((e) => [e.type, seconds(e.frame)]), [["candidate", 1.28], ["quiet", 2.016]]);
});

test("a soft continuation after a pause invalidates the candidate and retains the prefix", () => {
  const p = capture();
  p.feed(0.48, fan);
  p.feed(0.16, (i) => soft(i) + fan(i));
  p.feed(0.32, (i) => spoken(i) + fan(i));
  p.feed(0.8, fan);
  const before = p.snapshot();
  p.feed(2.24, (i) => soft(i) + fan(i));
  assert.deepEqual(p.events.filter((e) => ["candidate", "resumed", "quiet"].includes(e.type))
    .map((e) => e.type), ["candidate", "resumed"]);
  p.feed(1.84, fan);
  const final = p.snapshot();
  assert.equal(p.events.filter((e) => e.type === "quiet").length, 1);
  assert.ok(final.length >= 4 * sampleRate);
  assert.deepEqual(final.slice(0, before.length), before);
  const prefix = Math.floor(0.48 * sampleRate);
  const end = Math.floor(0.64 * sampleRate);
  assert.deepEqual(final.slice(prefix, end), Float32Array.from({ length: end - prefix },
    (_, i) => fan(prefix + i) + soft(prefix + i)));
});

test("room tone without speech reaches only the recording limit", () => {
  const p = capture();
  p.feed(30.1, fan);
  assert.deepEqual(p.events.map((e) => e.type), ["state", "limit"]);
  assert.equal(p.events[0].heardSpeech, false);
});

test("a change in fan volume after speech does not hold the microphone open", () => {
  const p = capture();
  p.feed(0.48, fan);
  p.feed(0.32, (i) => spoken(i) + fan(i));
  p.feed(1.12, tone(0.016, 125));
  assert.equal(p.events.filter((event) => event.type === "quiet").length, 1);
});

test("speech starting on the first frame can end over steady low hum", () => {
  const p = capture();
  const hum = tone(0.003 * Math.SQRT2, 211);
  const pcm16 = (x) => Math.round(32768 * x) / 32768;
  p.feed(0.4, (i) => pcm16(spoken(i) + hum(i)));
  p.feed(2, (i) => pcm16(hum(i)));
  const quiet = p.events.find((e) => e.type === "quiet");
  assert.equal(seconds(quiet.frame), 1.456);
  assert.deepEqual(p.snapshot().slice(0, 0.4 * sampleRate),
    Float32Array.from({ length: 0.4 * sampleRate }, (_, i) => pcm16(spoken(i) + hum(i))));
});

test("a steady soft vowel after immediate speech survives hum calibration", () => {
  const p = capture();
  const hum = tone(0.003 * Math.SQRT2, 211);
  const fundamental = tone(0.0031, 211);
  const harmonic = tone(0.0016, 633);
  const vowel = (i) => fundamental(i) + harmonic(i);
  p.feed(0.4, spoken);
  p.feed(2.4, vowel);
  assert.ok(!p.events.some((e) => e.type === "candidate"));
  p.feed(0.8, hum);
  p.feed(2.4, vowel);
  assert.deepEqual(p.events.filter((e) => ["candidate", "resumed", "quiet"].includes(e.type))
    .map((e) => e.type), ["candidate", "resumed"]);
  p.feed(2, hum);
  assert.equal(p.events.filter((e) => e.type === "quiet").length, 1);
});

test("a short answer can finish softly, while a burst followed by room tone stays unvoiced", () => {
  const vowel = tone(0.017, 195);
  const overtone = tone(0.009, 585);
  for (const [ending, expected] of [
    [(i) => vowel(i) + overtone(i), true],
    [tone(0.017, 195), false],
  ]) {
    const p = capture();
    p.feed(0.104, spoken);
    p.feed(0.048, ending);
    p.feed(2, () => 0);
    assert.equal(p.events.some((e) => e.type === "quiet"), expected);
  }
});

test("changing soft syllables establish speech below the loud onset threshold", () => {
  const p = capture();
  const stem = tone(0.006, 200);
  const harmonic = tone(0.006, 800);
  p.feed(0.2, (i) => 0.02 * stem(i));
  p.feed(0.8, (i) => {
    const strong = Math.floor(i / 1024) % 2;
    return strong ? 2 * stem(i) + harmonic(i) : stem(i) + 0.25 * harmonic(i);
  });
  p.feed(2, () => 0);
  assert.equal(p.events.filter((e) => e.type === "quiet").length, 1);
  assert.deepEqual(p.snapshot().slice(0, 3200),
    Float32Array.from({ length: 3200 }, (_, i) => 0.02 * stem(i)));
});

test("a single soft syllable yields an early transcript candidate and one matching final recording", () => {
  const p = capture();
  const stem = tone(0.006, 200);
  const harmonic = tone(0.006, 800);
  p.feed(0.048, (i) => stem(i) + 0.25 * harmonic(i));
  p.feed(0.056, (i) => 2 * stem(i) + harmonic(i));
  p.feed(0.36, () => 0);
  assert.ok(p.events.some((event) => event.type === "candidate"));
  const candidate = p.snapshot();
  p.feed(0.75, () => 0);
  assert.equal(p.events.filter((event) => event.type === "quiet").length, 1);
  assert.deepEqual(p.snapshot(), candidate);
});

test("modulated hum, steady harmonics and fluctuating colored noise stay unvoiced", () => {
  const fundamental = tone(0.008, 128);
  const harmonic = tone(0.003, 384);
  let seed = 123456, filtered = 0;
  function colored(i) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    filtered = 0.8 * filtered + 0.2 * (seed / 2 ** 31 - 1);
    return filtered * (Math.floor(i / 1200) % 2 ? 0.032 : 0.012);
  }
  for (const signal of [
    (i) => fundamental(i) * (0.9 + 0.6 * Math.sin(2 * Math.PI * seconds(i))),
    (i) => fundamental(i) + harmonic(i),
    colored,
  ]) {
    const p = capture();
    p.feed(4, signal);
    p.feed(2, () => 0);
    assert.deepEqual(p.events.map((e) => [e.type, e.heardSpeech]), [["state", false]]);
  }
});
