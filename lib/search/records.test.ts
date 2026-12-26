import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeRoles, readableWhere, type Access, type RecordType } from "@/lib/access/permissions";
import { searchRecords, type Searcher } from "./records";

const reads = (read: "own" | "team") => ({ create: false, read, edit: "no", delete: "no", stream: "no" }) as const;
const access = (records: Parameters<typeof mergeRoles>[0][number]["records"], admin = false): Access => ({
  userId: "me",
  admin,
  rights: mergeRoles([{ records, permissions: {}, fields: {} }]),
  teamIds: ["north"],
  teamUserIds: ["me"],
  removeCreated: false,
});

/** Stands in for a record table and remembers the filter it was asked with. */
function table(type: RecordType, asked: unknown[]): Searcher {
  return {
    type,
    find: async (_db, where, query) => {
      asked.push([type, where, query]);
      return [{ type, id: "1", label: query, detail: "", href: `/${type}/1`, group: "leads" }];
    },
  };
}
const context = (given: Access) => ({ access: given, db: {} as never });

test("a kind of record the person may not read is never searched", async () => {
  const asked: unknown[] = [];
  const person = access({ lead: reads("own") });
  const found = await searchRecords(context(person), " harbour ", [table("lead", asked), table("contact", asked)]);
  assert.deepEqual(
    found.map((record) => record.type),
    ["lead"],
  );
  assert.deepEqual(asked, [["lead", readableWhere(person, "lead"), "harbour"]]);
});

test("each search is narrowed to what the person may read", async () => {
  const asked: unknown[] = [];
  await searchRecords(context(access({ lead: reads("team") })), "ha", [table("lead", asked)]);
  assert.deepEqual(asked, [
    ["lead", { OR: [{ assignedToId: "me" }, { collaboratorIds: { has: "me" } }, { teamIds: { hasSome: ["north"] } }] }, "ha"],
  ]);
});

test("an admin is not narrowed, and one letter searches nothing", async () => {
  const asked: unknown[] = [];
  await searchRecords(context(access({}, true)), "ha", [table("lead", asked)]);
  assert.deepEqual(asked, [["lead", {}, "ha"]]);
  assert.deepEqual(await searchRecords(context(access({}, true)), " h ", [table("lead", asked)]), []);
  assert.equal(asked.length, 1);
});
