import { after, test } from "node:test";
import assert from "node:assert/strict";
import { closeDb, workspaceDb } from "@/lib/db";
import { authenticatePublic, openSession, publicSend } from "@/lib/support/public-chat";
import { detailsSchema, saveVisitorDetails } from "@/lib/support/visitor-details";
import { ensureWidget, saveWidget } from "@/lib/support/widget";
import { WIDGET_STRINGS } from "@/lib/support/widget-strings";
import { supportWorld } from "@/tests/support/support";

after(closeDb);

const HOME = { origin: "https://homes.example.com" };

test("a guest's details are kept with the wording they saw, and fill the conversation", async () => {
  const world = await supportWorld("Details");
  const db = workspaceDb(world.workspaceId);
  const refused = (code: string, work: () => Promise<unknown>) =>
    assert.rejects(work, (error: { code?: string }) => error.code === code);
  try {
    await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "US" } });
    const widget = await ensureWidget(world.tenant);
    await saveWidget(world.tenant, {
      allowedDomains: ["homes.example.com"],
      prechatFields: [{ key: "area", label: "Area", required: false }],
      autoMessages: {},
      quickReplies: [],
      offlineMode: "bot",
      autoCloseDays: null,
      botFirst: false,
    });
    const session = await openSession(widget.key, HOME);
    const ctx = await authenticatePublic(widget.key, session.token);
    const { ticketId } = await publicSend(ctx, { message: "Is 14 Harbour Street free on Tuesday?" });

    const privacy = WIDGET_STRINGS.en.privacy;
    const save = (input: Record<string, unknown>) => saveVisitorDetails(ctx, detailsSchema.parse({ privacy, ...input }));
    await refused("contact_required", () => save({ name: "Ann" }));
    await refused("phone_required", () => save({ email: "ann@example.com", wantsCall: true }));
    await refused("invalid_phone", () => save({ phone: "12" }));
    await refused("invalid_email", () => save({ email: "ann" }));
    await refused("privacy_changed", () => save({ email: "ann@example.com", privacy: "I agree to everything" }));

    await save({
      name: "Ann",
      email: "Ann@Example.com",
      phone: "(305) 555-0100",
      wantsCall: true,
      fields: { area: "Harbour", secret: "x" },
    });
    const visitor = await db.supportVisitor.findUniqueOrThrow({ where: { id: ctx.visitorId! } });
    assert.deepEqual(
      [visitor.name, visitor.email, visitor.phone, visitor.wantsCall, visitor.consentText],
      ["Ann", "ann@example.com", "+13055550100", true, privacy],
    );
    assert.ok(visitor.consentAt);
    assert.deepEqual(visitor.fields, { area: "Harbour", name: "Ann", email: "ann@example.com", phone: "+13055550100" });
    const ticket = await db.supportTicket.findUniqueOrThrow({ where: { id: ticketId } });
    assert.deepEqual(
      [ticket.requesterName, ticket.requesterEmail, ticket.requesterPhone],
      ["Ann", "ann@example.com", "+13055550100"],
    );

    // "Please call me back" is a lead with the wording they saw and a call for the team.
    const called = await db.callbackRequest.findFirstOrThrow({ where: { ticketId } });
    assert.deepEqual(
      [called.name, called.phone, called.consentText, called.leadId],
      ["Ann", "+13055550100", privacy, ticket.leadId],
    );
    const task = await db.task.findUniqueOrThrow({ where: { id: called.taskId! } });
    assert.deepEqual([task.kind, task.recordId, task.doneAt], ["call", ticket.leadId, null]);

    // The name on the conversation stays when the visitor later calls themselves something else.
    await save({ name: "Annie", email: "ann@example.com" });
    assert.equal((await db.supportTicket.findUniqueOrThrow({ where: { id: ticketId } })).requesterName, "Ann");
  } finally {
    await world.cleanup();
  }
});

test("someone who asks for a call before writing is a lead, and their first message joins it", async () => {
  const world = await supportWorld("Call first");
  const db = workspaceDb(world.workspaceId);
  try {
    await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "US" } });
    const widget = await ensureWidget(world.tenant);
    await db.supportWidget.updateMany({ data: { allowedDomains: ["homes.example.com"], botFirst: false } });
    const session = await openSession(widget.key, HOME);
    const ctx = await authenticatePublic(widget.key, session.token);
    const ask = () =>
      saveVisitorDetails(
        ctx,
        detailsSchema.parse({ privacy: WIDGET_STRINGS.en.privacy, phone: "(305) 555-0123", wantsCall: true }),
      );
    await Promise.all([ask(), ask()]);
    const leads = await db.lead.findMany();
    assert.deepEqual(
      leads.map((lead) => [lead.name, lead.phone, lead.source]),
      [["+13055550123", "+13055550123", "Website chat"]],
    );
    assert.equal(await db.callbackRequest.count({ where: { leadId: leads[0].id } }), 1);
    const { ticketId } = await publicSend(ctx, { message: "Is there a garden?" });
    assert.equal((await db.supportTicket.findUniqueOrThrow({ where: { id: ticketId } })).leadId, leads[0].id);
  } finally {
    await world.cleanup();
  }
});
