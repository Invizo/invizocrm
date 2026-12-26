import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, systemDb } from "@/lib/db";
import { staleUrlSources, supportHandlers } from "@/lib/support-bot/worker";
import { makeWorkspace, removeWorkspaces, stamp } from "../../tests/support/people";

const made: string[] = [];

after(async () => {
  await removeWorkspaces(...made);
  await closeDb();
});

test("web pages are read again a week after they were last read, others are left alone", async () => {
  const db = systemDb();
  const workspaceId = await makeWorkspace("Reading");
  made.push(workspaceId);
  const website = await db.website.create({ data: { workspaceId, name: "Main", slug: `reading-${stamp()}` } });
  const page = (title: string, daysAgo: number | null) =>
    db.botSource.create({
      data: {
        workspaceId,
        websiteId: website.id,
        kind: "URL",
        title,
        url: "https://pages.example/a",
        lastReadAt: daysAgo === null ? null : new Date(Date.now() - daysAgo * 86_400_000),
      },
    });
  const [never, old, fresh] = [await page("Never read", null), await page("Old", 8), await page("Fresh", 2)];
  const due = (await staleUrlSources()).map((source) => source.id);
  assert.ok(due.includes(never.id) && due.includes(old.id));
  assert.ok(!due.includes(fresh.id));
});

test("each support job has a handler", () => {
  assert.deepEqual(Object.keys(supportHandlers).sort(), [
    "support.actions-clean",
    "support.alert",
    "support.away-email",
    "support.event",
    "support.events-clean",
    "support.read-url",
    "support.recheck",
    "support.reread",
    "support.review",
    "support.summarize",
    "support.translate",
    "support.wake",
  ]);
});
