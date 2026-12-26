import assert from "node:assert/strict";
import test from "node:test";
import {
  errorText,
  LAUNCHER_WORDS,
  replyHintFor,
  shownBody,
  WIDGET_LANGUAGES,
  WIDGET_STRINGS,
  type WidgetStrings,
} from "@/lib/support/widget-strings";

// Words that are the same in both languages.
const SHARED = new Set(["de rateNeutral", "de fieldName", "de chat", "es chat", "it chat", "nl chat", "pt chat"]);

test("no widget language repeats English, and each keeps the places to fill in", () => {
  const english = WIDGET_STRINGS.en;
  for (const lang of WIDGET_LANGUAGES) {
    const strings = WIDGET_STRINGS[lang];
    assert.deepEqual(Object.keys(strings).sort(), Object.keys(english).sort(), lang);
    for (const key of Object.keys(english) as (keyof WidgetStrings)[]) {
      assert.ok(strings[key].trim(), `${lang} ${key} is empty`);
      for (const slot of english[key].match(/\{\w+\}/g) ?? [])
        assert.ok(strings[key].includes(slot), `${lang} ${key} lost ${slot}`);
      if (lang !== "en" && !SHARED.has(`${lang} ${key}`)) assert.notEqual(strings[key], english[key], `${lang} ${key}`);
    }
    if (lang !== "en")
      LAUNCHER_WORDS[lang].forEach((word, index) => assert.notEqual(word, LAUNCHER_WORDS.en[index], `${lang} launcher ${index}`));
    assert.ok(LAUNCHER_WORDS[lang][2].includes("{n}"), lang);
  }
});

test("the reply time, the server's own lines and errors follow the visitor's language", () => {
  const de = WIDGET_STRINGS.de;
  assert.equal(replyHintFor("en", 240), "We typically reply in about 4 h");
  assert.match(replyHintFor("de", 240), /^Wir antworten normalerweise in etwa 4\sStd\.$/);
  assert.match(replyHintFor("de", 45), /45\sMin\.$/);
  assert.equal(shownBody({ from: "system", body: "The visitor said a help article solved this." }, de), de.solvedNote);
  assert.equal(shownBody({ from: "visitor", body: "Sent a screenshot." }, de), de.sentScreenshot);
  // What a person wrote stays as written, even when it matches one of the server's lines.
  assert.equal(shownBody({ from: "agent", body: "Sent a screenshot." }, de), "Sent a screenshot.");
  assert.equal(
    shownBody({ from: "visitor", body: "This one is best handled by a person. I am passing it on." }, de),
    "This one is best handled by a person. I am passing it on.",
  );
  assert.equal(errorText("rate_limited", de), de.errRate);
  assert.equal(errorText("something_new", de), de.errGeneric);
  assert.equal(errorText(undefined, de), de.errGeneric);
});
