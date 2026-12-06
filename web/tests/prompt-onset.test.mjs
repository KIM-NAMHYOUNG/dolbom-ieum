import assert from "node:assert/strict";
import test from "node:test";
import { trimWavLeadIn } from "../src/promptOnset.ts";

function wav(onset, { channels = 1, type = "audio/wav" } = {}) {
  const rate = 16_000;
  const pcm = Buffer.alloc(2 * rate * channels);
  for (let i = 0; i < rate * channels; i++) {
    pcm.writeInt16LE(i < onset * channels ? (i % 2 ? -1 : 1) : 2 + i % 300, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2 * channels, 28);
  header.writeUInt16LE(2 * channels, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return new Blob([header, pcm], { type });
}

test("WAV playback drops only dither before the first quiet syllable, keeping a 50 ms margin", async () => {
  const original = wav(4000);
  const shortened = await trimWavLeadIn(original);
  const result = Buffer.from(await shortened.arrayBuffer());
  const source = Buffer.from(await original.arrayBuffer());
  const skippedBytes = (4000 - 800) * 2;
  assert.equal(shortened.type, "audio/wav");
  assert.equal(shortened.size, original.size - skippedBytes);
  assert.equal(result.readUInt32LE(4) + 8, shortened.size);
  assert.equal(result.readUInt32LE(40) + 44, shortened.size);
  assert.deepEqual(result.subarray(44), source.subarray(44 + skippedBytes));
});

test("immediate speech, silence with no onset, and unsupported encodings play intact", async () => {
  for (const blob of [wav(600), wav(16000), wav(4000, { channels: 2 }), wav(4000, { type: "audio/mpeg" })]) {
    assert.equal(await trimWavLeadIn(blob), blob);
  }
});
