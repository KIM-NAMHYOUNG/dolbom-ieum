import assert from "node:assert/strict";
import test from "node:test";
import { contactCategory, matchesContact, seoulDay, validDay } from "../src/contactFilters.ts";

test("finished calls and scheduled calls are separate from active, missed and cancelled contacts", () => {
  const expected = {
    finished: ["completed", "escalated"],
    scheduled: ["scheduled"],
    active: ["queued", "ringing", "in_progress"],
    missed: ["no_answer", "stopped"],
    cancelled: ["cancelled"],
  };
  for (const [category, states] of Object.entries(expected)) {
    for (const state of states) assert.equal(contactCategory(state), category);
  }
});

test("selected dates follow Seoul midnight for both ISO timestamps and the current Date", () => {
  assert.equal(seoulDay("2026-11-19T14:59:59Z"), "2026-11-19");
  assert.equal(seoulDay(new Date("2026-11-19T15:00:00Z")), "2026-11-20");
  assert.equal(seoulDay("2026-11-20T00:01:00+09:00"), "2026-11-20");
  assert.equal(seoulDay(null), null);
  assert.equal(seoulDay("invalid"), null);
});

test("calendar dates in bookmarked filters must exist", () => {
  for (const value of ["2024-02-29", "2026-11-20"]) assert.equal(validDay(value), value);
  for (const value of [null, "", "2026-02-29", "2026-04-31", "2026-13-01", "2026-1-01", "0000-01-01", "2026-11-20T00:00:00Z"]) {
    assert.equal(validDay(value), null);
  }
});

test("status and date constraints intersect and undated calls remain visible for all dates", () => {
  const booked = { state: "scheduled", occurred_at: "2026-11-19T15:01:00Z" };
  assert.ok(matchesContact(booked, "scheduled", "2026-11-20"));
  assert.ok(matchesContact(booked, "all", "2026-11-20"));
  assert.equal(matchesContact(booked, "scheduled", "2026-11-19"), false);
  assert.equal(matchesContact(booked, "finished", "2026-11-20"), false);
  const undated = { state: "completed", occurred_at: null };
  assert.ok(matchesContact(undated, "finished", null));
  assert.equal(matchesContact(undated, "finished", "2026-11-20"), false);
});
