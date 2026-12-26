import assert from "node:assert/strict";
import { test } from "node:test";
import { yesOrNo } from "@/lib/assistant/acts";
import { isolated, VISITOR_LANGUAGES, visitorLanguage } from "@/lib/i18n/locales";
import { mergeMessages } from "@/lib/i18n/translate";
import { wordsIn } from "@/lib/i18n/visitor-words";
import * as en from "@/messages/en";
import { loadMessages, type Namespace } from "@/messages";

const offered = ["de", "en", "ar"];

test("a visitor's own choice wins, then the browser, then the agency's language", () => {
  assert.equal(visitorLanguage(offered, "ar", "en-US,en;q=0.9"), "ar");
  assert.equal(visitorLanguage(offered, null, "fr-FR, en;q=0.5, ar;q=0.8"), "ar");
  assert.equal(visitorLanguage(offered, "fr", "es"), "de", "neither is offered");
  assert.equal(visitorLanguage(offered, null, null), "de");
  assert.equal(visitorLanguage(offered, null, "en;q=0"), "de", "q=0 means not wanted");
  assert.equal(visitorLanguage([], null, null), "en");
});

test("English fills a text that is not translated", () => {
  assert.deepEqual(mergeMessages({ a: "One", b: "Two" }, { a: "Eins" }), { a: "Eins", b: "Two" });
});

const holes = (text: string) => [...text.matchAll(/\{(\w+)[,}]/g)].map((hole) => hole[1]).sort();

test("every translation has the same places to fill in as the English text", async () => {
  for (const lang of VISITOR_LANGUAGES)
    for (const name of Object.keys(en) as Namespace[]) {
      const words = (await loadMessages(lang, name)) as Record<string, unknown>;
      for (const [key, english] of Object.entries(en[name] as Record<string, unknown>))
        if (typeof english === "string" && typeof words[key] === "string")
          assert.deepEqual([...new Set(holes(words[key]))], [...new Set(holes(english))], `${lang} ${name}.${key}`);
    }
});

test("what visitors read in emails and forms is translated in full", async () => {
  // Words that are the same in both languages, or are nothing but places to fill in.
  const same = /^(mailAt|type_MEETING|type_OPEN_HOUSE)$/;
  for (const lang of VISITOR_LANGUAGES.filter((entry) => entry !== "en")) {
    const words = (await loadMessages(lang, "visitor")) as Record<string, string>;
    for (const [key, english] of Object.entries(en.visitor))
      if (!same.test(key)) assert.notEqual(words[key], english, `${lang} ${key}`);
    assert.ok((await wordsIn(lang, "visitor"))("language"));
  }
});

test("a phone number keeps its direction inside an Arabic sentence only", () => {
  assert.equal(isolated("ar", "+971 50 123 4567"), "\u2068+971 50 123 4567\u2069");
  assert.equal(isolated("de", "+49 30 1234"), "+49 30 1234");
});

test("a short yes or no counts in every offered language", () => {
  for (const word of ["Yes", "Ja, bitte", "Oui", "Sí", "Sì", "Graag", "Sim", "হ্যাঁ", "نعم، تابع"])
    assert.equal(yesOrNo(word), true, word);
  for (const word of ["No", "Nein", "Non", "Nee", "Não", "না", "لا، شكراً", "إلغاء"]) assert.equal(yesOrNo(word), false, word);
  assert.equal(yesOrNo("نعم، لكن في وقت لاحق"), null);
});
