import assert from "node:assert/strict";
import { test } from "node:test";
import { returnTime } from "./return-time";

const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
const say = (at: string, lang: string, now: string, zone = "UTC") => plain(returnTime(at, lang, new Date(now), zone));

test("the return is named by day the way a person would say it", () => {
  assert.equal(say("2026-12-25T15:00:00Z", "en", "2026-12-25T08:00:00Z"), "today at 3:00 PM");
  assert.equal(say("2026-12-26T09:00:00Z", "en", "2026-12-25T18:00:00Z"), "tomorrow at 9:00 AM");
  assert.equal(say("2026-12-28T09:00:00Z", "en", "2026-12-25T18:00:00Z"), "on Monday at 9:00 AM");
  assert.equal(say("2027-01-04T09:00:00Z", "en", "2026-12-25T18:00:00Z"), "on Monday, January 4 at 9:00 AM");
});

test("the day is counted on the reader's clock", () => {
  // 22:00 UTC on the 25th is already the 26th in Dhaka.
  assert.equal(say("2026-12-26T03:00:00Z", "en", "2026-12-25T22:00:00Z", "Asia/Dhaka"), "today at 9:00 AM");
});

test("other languages get their own words", () => {
  assert.equal(say("2026-12-26T09:00:00Z", "de", "2026-12-25T18:00:00Z"), "morgen, 9:00");
  assert.equal(say("2026-12-28T09:00:00Z", "fr", "2026-12-25T18:00:00Z"), "lundi, 9:00");
});
