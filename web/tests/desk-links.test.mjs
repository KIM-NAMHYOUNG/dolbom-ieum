import assert from "node:assert/strict";
import test from "node:test";
import { callsLink, parseRoute, recordsLink } from "../src/route.ts";

test("legacy bookmarks that filter on document status open that document collection", () => {
  assert.deepEqual(parseRoute("#/review?session=면담%2F1&client=A+%26+B&from=calls&pending=1"), {
    kind: "review", sessionId: "면담/1", clientId: "A & B", from: "calls", filter: "needs", day: null, callFilter: "all", callDay: null,
  });
  assert.deepEqual(parseRoute("#/calls?client=c&pending=1"), { kind: "records", clientId: "c", filter: "needs", day: null });
  assert.deepEqual(parseRoute("#/calls?range=approved&day=2026-11-20"), { kind: "records", clientId: null, filter: "approved", day: "2026-11-20" });
});

test("a missed call can be opened without any interview and a document filter opens only records", () => {
  assert.deepEqual(parseRoute(callsLink({ callId: "부재/1", filter: "missed" })), {
    kind: "calls", clientId: null, sessionId: null, callId: "부재/1", filter: "missed", day: null,
  });
  assert.deepEqual(parseRoute(recordsLink({ clientId: "A & B", filter: "draft" })), {
    kind: "records", clientId: "A & B", filter: "draft", day: null,
  });
});

test("date selection accepts valid calendar days on the contact list and is optional on older URLs", () => {
  assert.equal(parseRoute(callsLink({ day: "2028-02-29", filter: "scheduled" })).day, "2028-02-29");
  assert.equal(parseRoute("#/calls?day=2026-02-29").day, null);
  assert.equal(callsLink({ day: "wrong" }), "#/calls");
  assert.equal(parseRoute("#/review?from=calls&session=s&callDay=2026-02-29").callDay, null);
  assert.equal(recordsLink({ callDay: "2026-11-20" }), "#/records");
});
