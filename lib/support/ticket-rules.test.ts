import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countsAsFirstResponse,
  isSendable,
  isVisibleToVisitor,
  normalizeTags,
  statusAfterMessage,
} from "@/lib/support/ticket-rules";

test("a note is never sendable or visible to the visitor", () => {
  assert.deepEqual([isSendable("NOTE"), isVisibleToVisitor("NOTE"), isSendable("AGENT")], [false, false, true]);
});

test("a visitor message reopens solved and pending tickets", () => {
  assert.equal(statusAfterMessage("SOLVED", "VISITOR"), "OPEN");
  assert.equal(statusAfterMessage("PENDING", "VISITOR"), "OPEN");
});

test("an agent reply can set the ticket to pending but never reopens a solved one", () => {
  assert.equal(statusAfterMessage("OPEN", "AGENT", { setPending: true }), "PENDING");
  assert.equal(statusAfterMessage("SOLVED", "AGENT", { setPending: true }), "SOLVED");
  assert.equal(statusAfterMessage("OPEN", "NOTE"), "OPEN");
});

test("only an agent reply is a first response", () => {
  assert.deepEqual(
    [countsAsFirstResponse("AGENT"), countsAsFirstResponse("NOTE"), countsAsFirstResponse("VISITOR")],
    [true, false, false],
  );
});

test("tags are cleaned and de-duplicated", () => {
  assert.deepEqual(normalizeTags([" Billing ", "billing", "Data Request", ""]), ["billing", "data-request"]);
});
