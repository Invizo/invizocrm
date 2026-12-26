import { test } from "node:test";
import assert from "node:assert/strict";
import { messageTranslation } from "@/lib/support/inbox-translation";

const conversation = { ready: true, off: false, visitorLanguage: "de", teamLanguage: "en", replyTo: "de", review: true };
const bot = { bot: { turnId: "t1", sources: [] } };

test("a bot answer reads as something sent to the visitor, and can be retried like a message", () => {
  const done = { status: "done", from: "de", to: "en", text: "Open Settings." };
  assert.deepEqual(
    messageTranslation(
      { authorType: "SYSTEM", body: "Öffne die Einstellungen.", translation: done, attachments: bot },
      conversation,
    ),
    { state: "translated", direction: "out", language: "de", other: "Öffne die Einstellungen." },
  );
  assert.deepEqual(
    messageTranslation({ authorType: "VISITOR", body: "Hallo", translation: done, attachments: null }, conversation),
    { state: "translated", direction: "in", language: "de", other: "Hallo" },
  );
  assert.equal(
    messageTranslation(
      { authorType: "SYSTEM", body: "Hallo", translation: { status: "failed", reason: "failed" }, attachments: bot },
      conversation,
    )?.state,
    "failed",
  );
  assert.equal(
    messageTranslation({ authorType: "SYSTEM", body: "Nobody online", translation: null, attachments: null }, conversation),
    null,
    "other automatic lines are the team's own words",
  );
});
