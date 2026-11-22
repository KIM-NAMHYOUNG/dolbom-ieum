import assert from "node:assert/strict";
import test from "node:test";
import { canAutoSendTranscript, parseTranscript } from "../src/transcript.ts";

const fromWhisper = { provider: "whisper_cpp", ms: 73 };

test("uncertain speech stays verbatim for confirmation", () => {
  const transcript = parseTranscript({ ...fromWhisper, text: "어허, 마니", needs_review: true });
  assert.equal(transcript.text, "어허, 마니");
  assert.equal(canAutoSendTranscript(transcript), false);
});

test("clear short affirmative and negative answers remain eligible for automatic sending", () => {
  for (const text of ["할 만해", "아니", "안 돼"]) {
    assert.equal(canAutoSendTranscript(parseTranscript({ ...fromWhisper, text, needs_review: false })), true);
  }
});

test("legacy responses work, simulated or malformed results cannot bypass review", () => {
  const legacy = parseTranscript({ ...fromWhisper, text: "괜찮아" });
  assert.equal(canAutoSendTranscript(legacy), true);
  assert.equal(canAutoSendTranscript({ ...legacy, provider: "fake" }), false);
  assert.throws(() => parseTranscript({ ...fromWhisper, text: "불확실", needs_review: "false" }));
});

test("simulated and silent responses never produce a draft or a prepared reply", () => {
  const fixtureText = "테스트 음성입니다";
  assert.throws(() => parseTranscript({ text: fixtureText, provider: "fake", ms: 1 }), /시험 모드/);
  assert.throws(() => parseTranscript({ ...fromWhisper, text: "  " }), /녹음에서/);
  assert.equal(parseTranscript({ ...fromWhisper, text: fixtureText }).text, fixtureText);
});
