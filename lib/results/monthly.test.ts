import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { sendMonthlySummaries } from "@/lib/results/monthly";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

after(async () => {
  await removeWorkspaces();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("the summary goes once to each chosen person who still belongs to the workspace", async () => {
  const workspace = await makeWorkspace("Summary", { timeZone: "America/Chicago" });
  const other = await makeWorkspace("Elsewhere");
  const [stays, left] = [await makePerson(workspace, "ADMIN"), await makePerson(workspace, "ADMIN")];
  await systemDb().membership.create({ data: { workspaceId: other, userId: left, kind: "ADMIN" } });
  await systemDb().membership.updateMany({
    where: { workspaceId: workspace, userId: left },
    data: { deactivatedAt: new Date() },
  });
  await systemDb().workspace.update({ where: { id: workspace }, data: { summaryUserIds: [stays, left] } });
  const queued = () => workspaceDb(workspace).outboxMessage.findMany({ where: { purpose: "summary" } });

  await sendMonthlySummaries(new Date("2026-12-01T09:00:00Z"));
  assert.equal((await queued()).length, 0, "3 in the morning there");
  await sendMonthlySummaries(new Date("2026-12-01T15:00:00Z"));
  await sendMonthlySummaries(new Date("2026-12-01T16:00:00Z"));
  const { email } = await systemDb().user.findUniqueOrThrow({ where: { id: stays } });
  assert.deepEqual(
    (await queued()).map((mail) => mail.toAddress),
    [email],
  );
});
