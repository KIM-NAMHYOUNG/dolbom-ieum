import assert from "node:assert/strict";
import test from "node:test";
import { historyLink, parseRoute, reviewLink } from "../src/route.ts";

test("returning from review preserves the originating list and its filters", () => {
  const id = "면담/1";
  const client = "A & B";
  const review = parseRoute(reviewLink(id, client, "calls", true));
  assert.deepEqual(review, { kind: "review", sessionId: id, clientId: client, from: "calls", pending: true });
  assert.deepEqual(parseRoute(historyLink(review.from, review.clientId, review.pending)), {
    kind: "calls", clientId: client, pending: true,
  });
});

test("a direct review link returns to all records and keeps legacy report and staff links available", () => {
  assert.deepEqual(parseRoute("#/review?session=123"), {
    kind: "review", sessionId: "123", clientId: null, from: "records", pending: false,
  });
  assert.deepEqual(parseRoute("#/report?session=123"), { kind: "report", sessionId: "123" });
  assert.deepEqual(parseRoute("#/staff?session=123"), { kind: "staff", sessionId: "123" });
});
