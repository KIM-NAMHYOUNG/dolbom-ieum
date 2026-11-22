import assert from "node:assert/strict";
import test from "node:test";
import { playLocalKoreanSpeech } from "../src/deviceSpeech.ts";

test("the silent test provider can use a local Korean voice and waits for speech to end", async () => {
  const korean = { localService: true, lang: "ko-KR" };
  const voices = [{ localService: false, lang: "ko-KR" }, { localService: true, lang: "en-US" }, korean];
  let utterance;
  let starts = 0;
  let cancels = 0;
  const engine = new EventTarget();
  engine.getVoices = () => voices;
  engine.speak = value => { utterance = value; };
  engine.cancel = () => { cancels++; };
  globalThis.window = { speechSynthesis: engine };
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };

  try {
    const controller = new AbortController();
    const speech = playLocalKoreanSpeech("오늘 기분은 어떠세요?", controller.signal, () => starts++);
    assert.equal(utterance.voice, korean);
    assert.equal(utterance.text, "오늘 기분은 어떠세요?");
    assert.equal(starts, 0);
    utterance.onstart();
    assert.equal(starts, 1);
    utterance.onend();
    await speech;
    assert.equal(cancels, 0);

    const pending = playLocalKoreanSpeech("다시 들려드릴게요.", controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(cancels, 1);

    voices.pop();
    await assert.rejects(playLocalKoreanSpeech("안녕하세요.", new AbortController().signal), /한국어 읽기 음성/);
  } finally {
    delete globalThis.window;
    delete globalThis.SpeechSynthesisUtterance;
  }
});
