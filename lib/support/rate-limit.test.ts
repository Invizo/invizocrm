import { test } from "node:test";
import assert from "node:assert/strict";
import { createLimiter } from "@/lib/support/rate-limit";

test("allows the limit, blocks the next, and resets after the window", () => {
  const limiter = createLimiter({ limit: 2, windowMs: 1000 });
  assert.deepEqual([limiter.take("a", 0), limiter.take("a", 1), limiter.take("a", 2)], [true, true, false]);
  assert.equal(limiter.take("b", 2), true);
  assert.equal(limiter.take("a", 1000), true);
});
