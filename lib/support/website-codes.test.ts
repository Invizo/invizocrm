import { test } from "node:test";
import assert from "node:assert/strict";
import { formatReference, parseReference, suggestCode } from "@/lib/support/reference";

test("a code is suggested from the name and never repeats a taken one", () => {
  assert.equal(suggestCode("Dashboard test app", new Set()), "DTA");
  assert.equal(suggestCode("Acme", new Set()), "ACM");
  assert.equal(suggestCode("Äpfel", new Set()), "APF");
  assert.equal(suggestCode("42", new Set()), "PR");
  assert.equal(suggestCode("Acme", new Set(["ACM"])), "ACME");
  const taken = new Set<string>();
  for (let n = 0; n < 40; n += 1) {
    const code = suggestCode("Dashboard test app", taken);
    assert.match(code, /^[A-Z]{2,5}$/);
    assert.ok(!taken.has(code), `${code} repeated`);
    taken.add(code);
  }
});

test("references are written and read as code, hyphen, number", () => {
  assert.equal(formatReference("DTA", 3), "DTA-3");
  assert.equal(formatReference(null, 3), "#3");
  assert.deepEqual(parseReference(" #dta-3 "), { code: "DTA", number: 3 });
  assert.equal(parseReference("#3"), null);
  assert.equal(parseReference("refund-2024 issue"), null);
});

test("codes: given on first need, unique in the workspace, chosen only before the first conversation, and searchable", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { websiteCodes, setWebsiteCode, WebsiteCodeError } = await import("@/lib/support/website-codes");
  const { createTicket, listTickets } = await import("@/lib/support/tickets");
  const stamp = `${Date.now()}${Math.round(Math.random() * 1e6)}`;
  const workspace = await prisma.workspace.create({ data: { name: "Codes", slug: `codes-${stamp}` } });
  const other = await prisma.workspace.create({ data: { name: "Codes other", slug: `codes-other-${stamp}` } });
  const website = (name: string, workspaceId = workspace.id) =>
    prisma.website.create({ data: { workspaceId, name, slug: `${name.replace(/\s/g, "-")}-${workspaceId}` } });
  try {
    const a = await website("Order Tracker");
    const b = await website("Order Tagger");
    const outside = await website("Order Tracker", other.id);
    // Two requests at once agree on what each website got.
    const [first, second] = await Promise.all([websiteCodes(workspace.id), websiteCodes(workspace.id)]);
    assert.deepEqual([...first], [...second]);
    assert.equal(first.get(a.id), "OT");
    assert.notEqual(first.get(b.id), "OT");
    assert.equal((await websiteCodes(other.id)).get(outside.id), "OT", "another workspace may use the same code");

    const ta = { workspaceId: workspace.id, websiteId: a.id };
    const tb = { workspaceId: workspace.id, websiteId: b.id };
    const refused = (run: Promise<unknown>, code: string) =>
      assert.rejects(run, (error) => error instanceof WebsiteCodeError && error.code === code);
    await refused(setWebsiteCode(tb, "ot"), "taken");
    await refused(setWebsiteCode(tb, "1A"), "invalid");
    assert.equal(await setWebsiteCode(tb, "tag"), "TAG");

    const solved = await createTicket(ta, { subject: "First of A", channel: "CHAT" });
    await createTicket(tb, { subject: "First of B", channel: "CHAT" });
    await prisma.supportTicket.update({ where: { id: solved.id }, data: { status: "SOLVED", solvedAt: new Date() } });
    await refused(setWebsiteCode(ta, "NEW"), "fixed");
    assert.equal(await setWebsiteCode(ta, "OT"), "OT", "saving the code it already has is not a change");

    const found = async (search: string, websiteIds: number[], view: "inbox" | "unassigned" = "unassigned") =>
      (await listTickets({ workspaceId: workspace.id, websiteIds }, { view, userId: "u", filters: { search } })).tickets
        .map((t) => t.subject)
        .sort();
    assert.deepEqual(
      await found("OT-1", [b.id]),
      ["First of A"],
      "a full reference is found in any view, whatever website filter is on",
    );
    assert.deepEqual(await found("tag-1", [a.id, b.id]), ["First of B"]);
    assert.deepEqual(await found("#1", [a.id, b.id]), ["First of A", "First of B"]);
    assert.deepEqual(await found("#1", [b.id]), ["First of B"]);
    assert.deepEqual(
      (
        await listTickets(
          { workspaceId: other.id, websiteIds: [outside.id] },
          { view: "inbox", userId: "u", filters: { search: "TAG-1" } },
        )
      ).tickets,
      [],
      "another workspace's code finds nothing",
    );
  } finally {
    await prisma.website.deleteMany({ where: { workspaceId: { in: [workspace.id, other.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, other.id] } } });
  }
});
