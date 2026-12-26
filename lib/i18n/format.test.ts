import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate, formatMoney, formatPercent, formatRelative, formatWaited } from "@/lib/i18n/format";

test("money keeps the currency of the amount", () => {
  assert.equal(formatMoney("en", 14.99), "$14.99");
  assert.equal(formatMoney("en", 385000, "EUR", { maximumFractionDigits: 0 }), "€385,000");
});

test("dates follow the given time zone", () => {
  assert.equal(formatDate("en", "2027-03-03T23:30:00Z", { dateStyle: "medium", timeZone: "Europe/Berlin" }), "Mar 4, 2027");
});

test("percent and relative time", () => {
  assert.equal(formatPercent("en", 0.125), "12.5%");
  const now = new Date("2027-03-03T12:00:00Z");
  assert.equal(formatRelative("en", "2027-03-01T12:00:00Z", now), "2 days ago");
  assert.equal(formatRelative("en", "2027-03-03T12:00:20Z", now), "now");
});

test("how long someone has waited, in one whole unit", () => {
  const now = new Date("2027-03-03T12:00:00Z");
  const waited = (since: string) => formatWaited("en", since, now);
  assert.equal(waited("2027-03-03T11:59:30Z"), null);
  assert.equal(waited("2027-03-03T11:59:00Z"), "1 minute");
  assert.equal(waited("2027-03-03T11:01:00Z"), "59 minutes");
  assert.equal(waited("2027-03-03T08:40:00Z"), "3 hours");
  assert.equal(waited("2027-03-01T11:00:00Z"), "2 days");
  // A clock that runs behind never shows time in the future.
  assert.equal(waited("2027-03-03T12:00:30Z"), null);
});
