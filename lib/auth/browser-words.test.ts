import assert from "node:assert/strict";
import { test } from "node:test";
import { browserWords } from "@/lib/auth/browser-words";

test("browsers are named by what they are, not by what else they claim to be", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)";
  assert.equal(browserWords(`${mac} Chrome/140.0.0.0 Safari/537.36`), "Chrome on macOS");
  assert.equal(browserWords(`${mac} Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0`), "Edge on macOS");
  assert.equal(browserWords(`${mac} Version/26.0 Safari/605.1.15`), "Safari on macOS");
  assert.equal(
    browserWords("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/140.0 Mobile Safari/604.1"),
    "Chrome on iPhone",
  );
  assert.equal(
    browserWords("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0"),
    "Firefox on Windows",
  );
  assert.equal(browserWords("curl/8.7.1"), null);
  assert.equal(browserWords(null), null);
});
