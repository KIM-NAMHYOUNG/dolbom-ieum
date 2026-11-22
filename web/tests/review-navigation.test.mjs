import assert from "node:assert/strict";
import test from "node:test";
import { callsLink, clientsLink, parseRoute, recordsLink } from "../src/route.ts";

test("the client directory keeps person selection across a deep link and browser back", () => {
  assert.deepEqual(parseRoute(clientsLink()), { kind: "clients", clientId: null });
  assert.deepEqual(parseRoute(clientsLink("A & B")), { kind: "clients", clientId: "A & B" });
  assert.deepEqual(parseRoute("#/staff?session=123&view=clients"), { kind: "staff", sessionId: "123" });
});

test("returning from review preserves the originating list and its filters", () => {
  const id = "면담/1";
  const client = "A & B";
  const day = "2026-11-20";
  const review = parseRoute(recordsLink({ sessionId: id, clientId: client, from: "calls", callFilter: "finished", callDay: day, day: "2026-11-18" }));
  assert.deepEqual(review, { kind: "review", sessionId: id, clientId: client, from: "calls", filter: "all", day: null, callFilter: "finished", callDay: day });
  assert.deepEqual(parseRoute(callsLink({ sessionId: review.sessionId, clientId: review.clientId, filter: review.callFilter, day: review.callDay })), {
    kind: "calls", clientId: client, sessionId: id, callId: null, filter: "finished", day,
  });
});

test("a record keeps its list's call date, person and review status when reopened and returned", () => {
  const list = parseRoute(recordsLink({ clientId: "A & B", filter: "approved", day: "2028-02-29" }));
  assert.deepEqual(list, { kind: "records", clientId: "A & B", filter: "approved", day: "2028-02-29" });
  const review = parseRoute(recordsLink({ ...list, sessionId: "면담/1" }));
  assert.deepEqual(review, { kind: "review", sessionId: "면담/1", clientId: list.clientId,
    from: "records", filter: list.filter, day: list.day, callFilter: "all", callDay: null });
  assert.deepEqual(parseRoute(recordsLink({ clientId: review.clientId, filter: review.filter, day: review.day })), list);
  assert.equal(recordsLink({ day: "2026-02-29" }), "#/records");
  assert.equal(parseRoute("#/review?session=s&day=2026-02-29").day, null);
});

test("switching review dates can return to the original call in its filtered list", () => {
  const context = { clientId: "A", from: "calls", callDay: "2026-11-20", callFilter: "finished" };
  const originalSession = "통화/1 & 2";
  const href = recordsLink({ ...context, sessionId: "earlier", returnSessionId: originalSession });
  const selected = parseRoute(href);
  assert.equal(selected.sessionId, "earlier");
  assert.equal(selected.returnSessionId, originalSession);
  assert.equal(callsLink({ clientId: selected.clientId, sessionId: selected.returnSessionId, filter: selected.callFilter, day: selected.callDay }),
    callsLink({ clientId: "A", sessionId: originalSession, filter: "finished", day: "2026-11-20" }));
  assert.equal(recordsLink({ ...context, sessionId: originalSession, returnSessionId: originalSession }),
    recordsLink({ ...context, sessionId: originalSession }));
  assert.equal(recordsLink({ sessionId: "record", returnSessionId: originalSession }), "#/review?session=record");
  assert.equal(parseRoute("#/review?session=s&returnSession=unrelated").returnSessionId, undefined);
});

test("a direct review link returns to all records and keeps legacy report and staff links available", () => {
  assert.deepEqual(parseRoute("#/review?session=123"), {
    kind: "review", sessionId: "123", clientId: null, from: "records", filter: "all", day: null, callFilter: "all", callDay: null,
  });
  assert.deepEqual(parseRoute("#/report?session=123"), { kind: "report", sessionId: "123" });
  assert.deepEqual(parseRoute("#/staff?session=123"), { kind: "staff", sessionId: "123" });
});
