import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { answerSaver } from "../src/answerSaver.ts";
import { dueStatus, emergencyBrief } from "../src/careProgress.ts";
import { emergencyHotlines, emergencyLabels } from "../src/presentation.ts";
import { parseRoute, visitLink } from "../src/route.ts";

test("a care step shows how late it is or how long is left", () => {
  const status = due => dueStatus({ row: { due }, today: "2026-12-07" });
  assert.deepEqual(status("2026-12-04"), { late: true, text: "기한 3일 지남" });
  assert.deepEqual(status("2026-12-07"), { late: false, text: "오늘까지" });
  assert.deepEqual(status("2026-12-11"), { late: false, text: "4일 남음" });
  assert.deepEqual(status(null), { late: false, text: "정해진 기한 없음" });
});

test("the 119 note carries the person's words, medicine and mobility", () => {
  const plan = { client: { alias: "김어르신", age_band: "80대 초반", living: "혼자 거주", baseline_adl: { 보행: "지팡이" } },
    medications: [{ name: "혈압약", schedule: "아침" }] };
  assert.equal(emergencyBrief({ alert: { evidence_quotes: ["숨이 안 쉬어져"] }, plan, label: "신체 응급 표현" }), [
    "대상자: 김어르신 (80대 초반, 혼자 거주)", "상황: 신체 응급 표현", "하신 말씀: \"숨이 안 쉬어져\"",
    "드시는 약: 혈압약 (아침)", "평소 움직임: 보행 지팡이", "주소와 연락처: 기관 명부에서 확인",
  ].join("\n"));
});

test("each kind of emergency names the number the safety rules use", () => {
  const lexicon = readFileSync(new URL("../../data/safety/lexicon.yaml", import.meta.url), "utf8");
  const rules = [...lexicon.matchAll(/- id: (\w+)\s+label: .+\s+hotline: "([\d-]+)"/g)].map(([, id, hotline]) => [id, hotline]);
  assert.deepEqual(emergencyHotlines, Object.fromEntries(rules));
  assert.deepEqual(Object.keys(emergencyHotlines).sort(), Object.keys(emergencyLabels).sort());
});

/** An answer whose saves finish only when the test says so. */
function savedByHand() {
  const sent = [];
  let state;
  const saver = answerSaver({ saved: "", onChange: next => { state = next; },
    send: text => new Promise((resolve, reject) => { sent.push({ text, resolve, reject }); }) });
  return { saver, sent, texts: () => sent.map(({ text }) => text), state: () => state };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("an answer saves itself after a pause in typing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { saver, texts } = savedByHand();
  saver.type("숨을");
  t.mock.timers.tick(1_900);
  saver.type("숨을 못 쉬겠대요");
  t.mock.timers.tick(1_900);
  await settle();
  assert.deepEqual(texts(), []);
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(texts(), ["숨을 못 쉬겠대요"]);
});

test("a newer answer waits for the older save and finishing waits for both", async () => {
  const { saver, sent, texts, state } = savedByHand();
  saver.type("두 끼");
  void saver.save();
  await settle();
  saver.type("두 끼 먹어요");
  const done = saver.save();
  await settle();
  assert.deepEqual(texts(), ["두 끼"]);
  sent[0].resolve();
  await settle();
  assert.deepEqual(texts(), ["두 끼", "두 끼 먹어요"]);
  sent[1].resolve();
  assert.equal(await done, true);
  assert.deepEqual(state(), { draft: "두 끼 먹어요", saved: "두 끼 먹어요", saving: false, failure: null });
});

test("leaving the page sends unsent text once, and a failed save can be retried", async () => {
  const { saver, sent, texts } = savedByHand();
  saver.flush();
  saver.type("어지럽대요");
  saver.flush();
  saver.flush();
  assert.deepEqual(texts(), ["어지럽대요"]);
  sent[0].reject(new Error("offline"));
  await settle();
  const retry = saver.save();
  await settle();
  assert.deepEqual(texts(), ["어지럽대요", "어지럽대요"]);
  sent[1].reject(new Error("offline"));
  assert.equal(await retry, false);
});

test("leaving the page puts back the saved answer while a newer one is still being sent", async () => {
  const { saver, sent, texts, state } = savedByHand();
  saver.type("두 끼");
  void saver.save();
  await settle();
  sent[0].resolve();
  await settle();
  saver.type("세 끼");
  void saver.save();
  await settle();
  saver.type("두 끼");
  saver.flush();
  assert.deepEqual(texts(), ["두 끼", "세 끼", "두 끼"]);
  const done = saver.save();
  sent[2].resolve();
  sent[1].resolve();
  assert.equal(await done, true);
  assert.deepEqual(texts(), ["두 끼", "세 끼", "두 끼"]);
  assert.deepEqual(state(), { draft: "두 끼", saved: "두 끼", saving: false, failure: null });
});

test("finishing waits for an answer sent while the page was hidden", async () => {
  const { saver, sent, texts } = savedByHand();
  saver.type("두 끼");
  void saver.save();
  await settle();
  saver.type("숨을 못 쉬겠대요");
  let finished = false;
  const done = saver.save().then(saved => { finished = true; return saved; });
  saver.flush();
  sent[0].resolve();
  await settle();
  assert.equal(finished, false);
  sent[1].resolve();
  assert.equal(await done, true);
  assert.deepEqual(texts(), ["두 끼", "숨을 못 쉬겠대요"]);
});

test("an answer put back after a failed save is sent again, since the failed one may have arrived", async () => {
  const { saver, sent, texts } = savedByHand();
  saver.type("어지럽대요");
  void saver.save();
  await settle();
  sent[0].reject(new Error("timeout"));
  await settle();
  saver.type("");
  void saver.save();
  await settle();
  assert.deepEqual(texts(), ["어지럽대요", ""]);
});

test("a visit link reopens the same person or interview", () => {
  assert.deepEqual(parseRoute(visitLink()), { kind: "visit", clientId: null, sessionId: null });
  assert.deepEqual(parseRoute(visitLink({ clientId: "A & B" })), { kind: "visit", clientId: "A & B", sessionId: null });
  assert.deepEqual(parseRoute(visitLink({ sessionId: "s1" })), { kind: "visit", clientId: null, sessionId: "s1" });
});
