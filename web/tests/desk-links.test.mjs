import assert from "node:assert/strict";
import test from "node:test";
import { listHash, openHash, rangeFromHash } from "../src/desk-links.ts";
import { parseRoute } from "../src/route.ts";

test("desk links keep the review deep link and the pending filter", () => {
  const href = openHash("면담/1", "A & B", "calls", "pending");
  assert.equal(rangeFromHash(href), "pending");
  assert.deepEqual(parseRoute(href), {
    kind: "review", sessionId: "면담/1", clientId: "A & B", from: "calls", pending: true,
  });
  const back = listHash("calls", "A & B", "pending");
  assert.deepEqual(parseRoute(back), { kind: "calls", clientId: "A & B", pending: true });
});

test("an approved filter stays on the calls list without changing the legacy route shape", () => {
  const href = listHash("calls", null, "approved");
  assert.equal(href, "#/calls?range=approved");
  assert.equal(rangeFromHash(href), "approved");
  assert.deepEqual(parseRoute(href), { kind: "calls", clientId: null, pending: false });
  assert.equal(rangeFromHash("#/review?session=123"), "all");
});
