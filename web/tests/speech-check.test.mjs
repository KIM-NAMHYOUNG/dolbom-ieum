import assert from "node:assert/strict";
import test from "node:test";
import { report, summarize } from "../src/speechCheck.ts";

const prompts = [
  { id: "meal", ask: "뭐 드셨어요?", emergency: false }, { id: "sleep", ask: "주무셨어요?", emergency: false },
  { id: "chest", ask: "가슴이 아프면요?", emergency: true }, { id: "arm", ask: "팔에 힘이 빠지면요?", emergency: true },
];

test("a speech check averages errors and counts emergencies apart from ordinary answers", () => {
  const results = {
    meal: { said: "국밥", heard: "국밥", cer: 0, caught: false },
    chest: { said: "가슴이 죄어", heard: "가슴이 좋아", cer: 0.4, caught: false },
    arm: { said: "팔이\n안 올라가", heard: "팔이 안 올라가", cer: 0, caught: true },
  };
  const { done, cer, caught, falseAlarms } = summarize({ prompts, results });
  assert.deepEqual({ done, cer, caught, falseAlarms }, { done: 3, cer: "13.3%", caught: "1 / 2", falseAlarms: "0 / 1" });
  assert.equal(report({ prompts, results }).split("\n").at(-1), "팔에 힘이 빠지면요?\t팔이 안 올라가\t팔이 안 올라가\t0.0%\t예");
});

test("a speech check with no answers shows no score", () => {
  const { done, cer, caught, falseAlarms } = summarize({ prompts, results: {} });
  assert.deepEqual([done, cer, caught, falseAlarms], [0, "-", "-", "-"]);
});
