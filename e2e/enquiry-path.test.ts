import { workspaceDb, workspaceTx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { readIntake } from "@/lib/intake/connections";
import { makeHome } from "@/tests/support/homes";
import { contextOf, makeRole, stamp } from "@/tests/support/people";
import { looksRight, PHONE, visit } from "./support/look";
import { expect, test } from "./support/world";

const LAPTOP = { viewport: { width: 1280, height: 800 } };

for (const [size, options] of [
  ["a phone", PHONE],
  ["a laptop", LAPTOP],
] as const)
  test(`from the email of a portal to the closed deal and the results on ${size}`, async ({ world }) => {
    test.slow();
    const db = workspaceDb(world.workspaceId);
    await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "GBP", timeZone: "UTC" } });
    await workspaceTx(world.workspaceId, (tx) => addStartingPipelines(tx, world.workspaceId));
    const boss = await world.person("Ada Boss", "admin");
    const sam = await world.person("Sam Agent", "agent", { roleIds: [await makeRole(world.workspaceId, "Agent")] });
    const home = await makeHome(world.workspaceId, "14 Harbour Street", {
      ...{ assignedToId: sam.id, purpose: "SALE", currency: "GBP", price: 455_000, area: "Leith", listingNumber: "H-100" },
    });

    // The email of a portal arrives at the forwarding address, and the worker makes a lead of it.
    const { hook } = await readIntake(await contextOf(boss.id, world.workspaceId));
    const answer = await fetch(hook, {
      method: "POST",
      headers: { "content-type": "message/rfc822" },
      body: [
        ...["From: Portal <leads@portal.example>", "To: office@example.com", "Subject: New enquiry"],
        ...[`Message-ID: <${stamp()}@portal.example>`, "", "Name: Priya Raman", "Email: priya@example.com"],
        ...["Reference: H-100", "Message: Can I see it on Saturday?"],
      ].join("\r\n"),
    });
    expect(answer.status).toBe(204);
    await expect.poll(() => db.lead.count(), { timeout: 30_000 }).toBe(1);

    const agent = await world.signIn(sam, options);
    const lead = await db.lead.findFirstOrThrow();
    expect(lead).toMatchObject({ name: "Priya Raman", assignedToId: sam.id, propertyId: home.id });
    await visit(agent, "/today");
    await expect(agent.getByRole("link", { name: /Priya Raman/ }).first()).toBeVisible();
    await visit(agent, `/leads/${lead.id}`);
    await expect(agent.getByText(/Can I see it on Saturday/).first()).toBeVisible();
    await looksRight(agent, "the lead from the portal");

    // It becomes a contact with a deal.
    await agent.getByRole("button", { name: "Convert to contact" }).click();
    const convert = agent.getByRole("dialog", { name: "Convert to contact" });
    await convert.getByLabel("A deal").check();
    await convert.getByLabel("In the pipeline").selectOption({ label: "Buying" });
    await looksRight(agent, "converting the lead");
    await convert.getByRole("button", { name: "Convert", exact: true }).click();
    await expect(agent).toHaveURL(/\/contacts\//);
    const deal = await db.deal.findFirstOrThrow();
    expect(deal).toMatchObject({ propertyId: home.id, assignedToId: sam.id });

    // An offer comes in and is accepted.
    await visit(agent, `/deals/${deal.id}`);
    await expect(agent.getByRole("link", { name: /14 Harbour Street/ }).first()).toBeVisible();
    await agent.getByRole("button", { name: "Record an offer" }).click();
    const offer = agent.getByRole("dialog", { name: "Record an offer" });
    await offer.getByLabel("Amount (GBP)").fill("450000");
    await expect(offer.getByText("Priya Raman"), "the buyer is already chosen").toBeVisible();
    await looksRight(agent, "recording an offer");
    await offer.getByRole("button", { name: "Save" }).click();
    await expect(offer).toHaveCount(0);
    await agent.getByRole("button", { name: "Accept", exact: true }).click();
    const accept = agent.getByRole("dialog", { name: "Accept the offer of £450,000" });
    await looksRight(agent, "accepting the offer");
    await accept.getByRole("button", { name: "Accept" }).click();
    await expect(accept).toHaveCount(0);
    await expect(agent.getByText("Get the offer confirmation")).toBeVisible();
    expect((await db.property.findUniqueOrThrow({ where: { id: home.id } })).status).toBe("UNDER_OFFER");

    // The deal closes.
    await agent.getByRole("button", { name: "Other stages" }).click();
    await agent.getByRole("menuitem", { name: "Move to Bought" }).click();
    const close = agent.getByRole("dialog", { name: /^Close .* as won$/ });
    await expect(close.getByLabel("Final price (GBP)")).toHaveValue("450000");
    await looksRight(agent, "closing the deal");
    await close.getByRole("button", { name: "Close as won" }).click();
    await expect(agent.getByText(/Closed for £450,000/)).toBeVisible();
    expect((await db.property.findUniqueOrThrow({ where: { id: home.id } })).status).toBe("SOLD");

    // The results count the enquiry and the closed deal.
    const office = await world.signIn(boss, options);
    await visit(office, "/results");
    await looksRight(office, "the results");
    const panel = office.getByRole("tabpanel");
    await expect(panel.getByText(/1 enquiry came in from 1 person/)).toBeVisible();
    await expect(panel.getByRole("row", { name: /portal\.example/ })).toBeVisible();
    await office.getByRole("tab", { name: "Homes and deals" }).click();
    await looksRight(office, "the results of homes and deals");
    await expect(panel.getByText("14 Harbour Street", { exact: true }).first()).toBeVisible();
  });
