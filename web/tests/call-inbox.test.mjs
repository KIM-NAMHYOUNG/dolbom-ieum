import assert from "node:assert/strict";
import test from "node:test";
import {
  checklistCaption, detailWhen, elapsedLabel, evidenceMark, groupCalls, listWhen, reviewAction, rowStatus,
} from "../src/callInbox.ts";

const now = new Date("2026-11-19T01:00:00Z");

function row(partial) {
  return {
    call_id: "call_id" in partial ? partial.call_id : null,
    session_id: "session_id" in partial ? partial.session_id : "s",
    client_id: "c",
    alias: "어르신",
    channel: "web",
    occurred_at: partial.occurred_at ?? null,
    state: partial.state ?? "completed",
    review_status: partial.review_status ?? null,
  };
}

test("needs-review calls put escalations first and then the oldest call", () => {
  const groups = groupCalls([
    row({ call_id: "new", occurred_at: "2026-11-19T01:00:00Z", review_status: "pending" }),
    row({ call_id: "old", occurred_at: "2026-11-19T00:00:00Z", review_status: "draft" }),
    row({ call_id: "sos", occurred_at: "2026-11-19T00:30:00Z", state: "escalated", review_status: "pending" }),
    row({ call_id: "done", occurred_at: "2026-11-18T01:00:00Z", review_status: "approved" }),
    row({ call_id: "older-done", occurred_at: "2026-11-17T01:00:00Z", review_status: "approved" }),
  ]);
  assert.deepEqual(groups.needs.map(item => item.call_id), ["sos", "old", "new"]);
  assert.deepEqual(groups.earlier.map(item => item.call_id), ["done", "older-done"]);
});

test("status text stays quiet except for review and escalation", () => {
  assert.deepEqual(rowStatus(row({ review_status: "pending", state: "completed" })), {
    chips: [{ tone: "wait", label: "검토 대기" }], text: "통화 완료", dim: false,
  });
  assert.deepEqual(rowStatus(row({ review_status: "pending", state: "escalated" })), {
    chips: [{ tone: "wait", label: "검토 대기" }, { tone: "sos", label: "응급 안내 후 종료" }], text: "", dim: false,
  });
  assert.deepEqual(rowStatus(row({ review_status: "approved" })), {
    chips: [], text: "승인 완료 · 통화 완료", dim: false,
  });
  assert.equal(rowStatus(row({ call_id: "x", session_id: null, state: "cancelled" })).text, "취소 · 면담 없음");
  assert.equal(rowStatus(row({ call_id: "x", session_id: null, state: "cancelled" })).dim, true);
  assert.equal(reviewAction(row({ review_status: "draft" })), "검토하기");
  assert.equal(reviewAction(row({ review_status: "approved" })), "기록 보기");
  assert.equal(reviewAction(row({ session_id: null, state: "cancelled" })), null);
});

test("evidence counts come from the question and answer, and a missing answer is marked", () => {
  assert.deepEqual(evidenceMark({ question: {}, answer: {} }), { missing: false, text: "발화 2" });
  assert.deepEqual(evidenceMark({ question: null, answer: {} }), { missing: false, text: "발화 1" });
  assert.deepEqual(evidenceMark({ question: {}, answer: null }), { missing: true, text: "근거 없음" });
  assert.equal(checklistCaption(4, 1), "면담 체크리스트 4개 항목 중 1개는 근거 발화가 없어요.");
  assert.equal(checklistCaption(4, 0), "면담 체크리스트 4개 항목 모두 근거 발화가 있어요.");
  assert.equal(checklistCaption(0, 0), "정리된 면담 항목이 없어요.");
});

test("list times use Seoul morning, yesterday, and month-day labels", () => {
  assert.equal(listWhen("2026-11-19T00:30:00Z", now), "오전 9:30");
  assert.equal(listWhen("2026-11-18T01:00:00Z", now), "어제");
  assert.equal(listWhen("2026-11-17T01:00:00Z", now), "11월 17일");
  assert.equal(detailWhen("2026-11-19T01:00:00Z"), "11월 19일 (목) 오전 10:00");
  assert.equal(elapsedLabel("2026-11-18T14:00:00Z", now), "11시간");
  assert.equal(listWhen(null, now), "시각 미기록");
});
