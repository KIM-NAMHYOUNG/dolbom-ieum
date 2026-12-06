import assert from "node:assert/strict";
import test from "node:test";
import {
  checklistCaption, detailWhen, elapsedLabel, evidenceMark, groupCalls, groupRecordsByPerson, listWhen, reviewAction, rowStatus,
} from "../src/callInbox.ts";

const now = new Date("2026-11-19T01:00:00Z");

function row(partial) {
  return {
    call_id: "call_id" in partial ? partial.call_id : null,
    session_id: "session_id" in partial ? partial.session_id : "s",
    client_id: partial.client_id ?? "c",
    alias: partial.alias ?? "어르신",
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

test("records with matching aliases stay with their own client, in Korean name and id order", () => {
  const people = groupRecordsByPerson([
    row({ client_id: "a", alias: "박영희", session_id: "park" }),
    row({ client_id: "c", alias: "김영희", session_id: "kim-c" }),
    row({ client_id: "b", alias: "김영희", session_id: "kim-b" }),
  ]);
  assert.deepEqual(people.map(person => [person.alias, person.clientId, person.count, person.days.get(null)[0].session_id]), [
    ["김영희", "b", 1, "kim-b"], ["김영희", "c", 1, "kim-c"], ["박영희", "a", 1, "park"],
  ]);
});

test("each person retains every interview, grouped by Seoul day, newest first with undated records last", () => {
  const records = [
    row({ session_id: "undated" }),
    row({ session_id: "late-evening", occurred_at: "2026-11-19T14:59:59Z" }),
    row({ session_id: "midnight", occurred_at: "2026-11-19T15:00:00Z" }),
    row({ session_id: "later", occurred_at: "2026-11-20T04:00:00Z" }),
  ];
  const [person] = groupRecordsByPerson(Object.freeze(records));
  assert.equal(person.count, 4);
  assert.deepEqual([...person.days].map(([day, group]) => [day, group.map(item => item.session_id)]), [
    ["2026-11-20", ["later", "midnight"]], ["2026-11-19", ["late-evening"]], [null, ["undated"]],
  ]);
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
  assert.equal(rowStatus(row({ review_status: "pending", state: "stopped" })).text, "중간 종료");
  assert.equal(rowStatus(row({ call_id: "x", session_id: null, state: "cancelled" })).text, "취소 · 면담 없음");
  assert.equal(rowStatus(row({ call_id: "x", session_id: null, state: "cancelled" })).dim, true);
  assert.equal(reviewAction(row({ review_status: "draft" })), "검토하기");
  assert.equal(reviewAction(row({ review_status: "approved" })), "기록 보기");
  assert.equal(reviewAction(row({ session_id: null, state: "cancelled" })), null);
  assert.equal(reviewAction(row({ state: "completed", review_status: null })), null);
  assert.equal(reviewAction(row({ state: "no_answer" })), null);
});

test("source counts distinguish unanswered questions from items with no dialogue", () => {
  assert.equal(evidenceMark({ question: {}, answer: {} }), "발화 2개");
  assert.equal(evidenceMark({ question: null, answer: {} }), "발화 1개");
  assert.equal(evidenceMark({ question: {}, answer: null }), "질문만 있음");
  assert.equal(evidenceMark({ question: null, answer: null }), "발화 없음");
});

test("the checklist counts recorded and unrecorded items", () => {
  assert.equal(checklistCaption(4, 1), "전체 4개 항목 · 기록됨 3개 · 미기록 1개");
  assert.equal(checklistCaption(4, 0), "전체 4개 항목 · 기록됨 4개 · 미기록 0개");
  assert.equal(checklistCaption(4, 4), "전체 4개 항목 · 기록됨 0개 · 미기록 4개");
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
