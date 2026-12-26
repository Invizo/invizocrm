import type { Lead, LeadRule, LeadRules } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { may, mayCreate, reaches } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { createDealIn } from "@/lib/deals/deals";
import { diff, recordChange, type Actor } from "@/lib/history/record";
import { conflict, forbidden, invalid } from "@/lib/http/errors";
import { DEFINITIONS } from "@/lib/records/definitions";
import { findDuplicates } from "@/lib/records/duplicates";
import { create, factsOf, findReadable, linked, rematch, type Became, type By } from "@/lib/records/engine";
import { notify } from "@/lib/records/notifications";
import { checkRecord } from "@/lib/records/values";
import { branchFor, type CameThrough } from "@/lib/workspace/branches";

const leads = DEFINITIONS.leads;

export const leadRulesInput = z.object({
  rule: z.enum(["NEXT_IN_TURN", "BY_AREA", "UNASSIGNED"]),
  agentIds: z.array(z.string().max(40)).max(200),
  areas: z.record(z.string().trim().min(1).max(60), z.string().max(40)),
});
export type LeadRulesView = { rule: LeadRule; agentIds: string[]; areas: Record<string, string> };

export async function readLeadRules({ db }: Pick<CrmContext, "db">): Promise<LeadRulesView> {
  const found = await db.leadRules.findFirst();
  return {
    rule: found?.rule ?? "UNASSIGNED",
    agentIds: found?.agentIds ?? [],
    areas: (found?.areas ?? {}) as Record<string, string>,
  };
}

export async function saveLeadRules(by: Pick<CrmContext, "workspaceId" | "actor">, input: LeadRulesView): Promise<void> {
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    const areas = Object.fromEntries(Object.entries(input.areas).map(([area, id]) => [area.trim().toLowerCase(), id]));
    const people = [...new Set([...input.agentIds, ...Object.values(areas)])];
    if ((await db.membership.count({ where: { userId: { in: people } } })) !== people.length)
      throw invalid("One of these people is not in this workspace.");
    if (input.rule === "NEXT_IN_TURN" && !input.agentIds.length)
      throw invalid("Check the marked fields.", { agentIds: "Choose at least one person." });
    const before = await db.leadRules.findFirst();
    const data = { rule: input.rule, agentIds: [...new Set(input.agentIds)], areas };
    await db.leadRules.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
    const changes = diff({ rule: before?.rule ?? "UNASSIGNED" }, { rule: input.rule });
    await recordChange(
      db,
      workspaceId,
      by.actor,
      "settings",
      { type: "workspace", id: workspaceId, label: "Lead assignment" },
      changes,
    );
  });
}

/**
 * Who gets a new lead: the property's agent, else the workspace rule. Inactive people are passed over. Call inside
 * the transaction that creates the lead: the row lock makes two leads at once go to two different people.
 */
export async function agentForLead(
  db: Tx,
  { propertyAgentId, areas, branchId }: { propertyAgentId?: string | null; areas: readonly string[]; branchId?: string | null },
): Promise<string | null> {
  const active = async (ids: string[]) =>
    new Set(
      (await db.membership.findMany({ where: { userId: { in: ids }, deactivatedAt: null }, select: { userId: true } })).map(
        (member) => member.userId,
      ),
    );
  if (propertyAgentId && (await active([propertyAgentId])).size) return propertyAgentId;
  const [rules] = await db.$queryRaw<LeadRules[]>`SELECT * FROM "LeadRules" FOR UPDATE`;
  if (!rules || rules.rule === "UNASSIGNED") return null;
  if (rules.rule === "BY_AREA") {
    const byArea = rules.areas as Record<string, string>;
    const wanted = areas.map((area) => byArea[area.trim().toLowerCase()]).filter(Boolean);
    const here = await active(wanted);
    return wanted.find((id) => here.has(id)) ?? null;
  }
  const everyone = await active(rules.agentIds);
  const office = branchId
    ? (
        await db.teamMember.findMany({ where: { teamId: branchId, userId: { in: [...everyone] } }, select: { userId: true } })
      ).map((member) => member.userId)
    : [];
  // People of the branch take turns among themselves. When none of them is in the list, everyone does.
  const here = office.length ? new Set(office) : everyone;
  const start = rules.agentIds.indexOf(rules.lastAgentId ?? "") + 1;
  const turn = [...rules.agentIds.slice(start), ...rules.agentIds.slice(0, start)].find((id) => here.has(id)) ?? null;
  if (turn) await db.leadRules.updateMany({ data: { lastAgentId: turn } });
  return turn;
}

export type OutsideLead = {
  values: Record<string, unknown>;
  propertyId?: string | null;
  propertyAgentId?: string | null;
  /** The website or number it came through, which decides the branch when home and area do not. */
  through?: CameThrough;
  /** The language they wrote in or read the page in. */
  language?: string | null;
};

/** A lead from the website, the chatbot or a call: nobody is signed in, so the rules choose the agent. */
export async function addOutsideLead(
  db: Tx,
  workspace: { id: string; country: string },
  actor: Actor,
  { values: raw, propertyId, propertyAgentId, through, language }: OutsideLead,
): Promise<{ id: string; assignedToId: string | null }> {
  const { values, errors } = checkRecord(leads, raw, workspace.country);
  if (Object.keys(errors).length) throw invalid("Check the marked fields.", errors);
  for (const [field, value] of Object.entries(values)) if (value === null) delete values[field];
  const areas = (values.areas as string[] | undefined) ?? [];
  const branchId = await branchFor(db, { propertyId, areas, through });
  const assignedToId = await agentForLead(db, { propertyAgentId, areas, branchId });
  const member = assignedToId ? await db.membership.findFirst({ where: { userId: assignedToId } }) : null;
  const row = await db.lead.create({
    data: {
      ...(values as { name: string }),
      workspaceId: workspace.id,
      propertyId,
      language,
      assignedToId,
      teamIds: await teamsOfLead(db, branchId, member?.defaultTeamId),
    },
  });
  const label = row.name;
  await recordChange(
    db,
    workspace.id,
    actor,
    "created",
    { type: "lead", id: row.id, label },
    { name: { from: null, to: label } },
  );
  await notify(db, workspace.id, actor, [assignedToId], "assigned", { recordType: "lead", recordId: row.id, label });
  return { id: row.id, assignedToId };
}

/** The branch, with the agent's own team unless that is another branch: an enquiry belongs to one of them. */
async function teamsOfLead(db: Tx, branchId: string | null, own: string | null | undefined): Promise<string[]> {
  if (!own || own === branchId) return branchId ? [branchId] : [];
  if (!branchId) return [own];
  return (await db.branch.count({ where: { teamId: own } })) ? [branchId] : [branchId, own];
}

export const convertInput = z.object({
  /** Link to this contact, or null to create one. Left out: create one unless a likely match exists. */
  contactId: z.string().max(40).nullable().optional(),
  /** What else to make of it. Each takes over what the lead says. */
  request: z.boolean().default(false),
  property: z
    .object({ name: z.string().trim().min(1, "Enter the street and number.").max(200), area: z.string().max(100).nullish() })
    .optional(),
  deal: z.object({ pipelineId: z.string().max(40) }).optional(),
});

const TYPE_OF_WANT = { BUY: "buyer", RENT: "tenant", SELL: "seller", LET: "landlord", VALUATION: "seller" } as const;

/** Turns a lead into a contact, new or existing. The lead stays readable and points to the contact. */
export async function convertLead(by: By, id: string, input: z.input<typeof convertInput>): Promise<{ contactId: string }> {
  const { contactId, became } = await workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, leads, id);
    if (!may(by.access, "lead", "edit", factsOf(row))) throw forbidden();
    const lead = await db.lead.findUniqueOrThrow({ where: { id } });
    if (lead.contactId) return { contactId: lead.contactId, became: [] };
    const type = lead.wants ? TYPE_OF_WANT[lead.wants] : null;
    let contactId: string;
    if (input.contactId) {
      const contact = await findReadable(db, by.access, DEFINITIONS.contacts, input.contactId);
      contactId = contact.id;
      // Only someone who may change the contact adds to it. The link itself needs no more than reading.
      if (may(by.access, "contact", "edit", factsOf(contact))) {
        const join = (field: string, value: string | null) => [
          ...new Set([...(contact[field] as string[]), ...(value ? [value] : [])]),
        ];
        await db.contact.update({
          where: { id: contactId },
          data: { emails: join("emails", lead.email), phones: join("phones", lead.phone), types: join("types", type) },
        });
      }
    } else {
      if (!mayCreate(by.access, "contact")) throw forbidden();
      if (input.contactId === undefined) {
        const matches = (await findDuplicates(by, { emails: [lead.email], phones: [lead.phone] }, db)).filter(
          (match) => match.slug === "contacts",
        );
        if (matches.length) throw conflict("contact_exists", "A contact with the same details exists.", { matches });
      }
      const contact = await db.contact.create({
        data: {
          workspaceId: by.workspaceId,
          name: lead.name,
          emails: lead.email ? [lead.email] : [],
          phones: lead.phone ? [lead.phone] : [],
          types: type ? [type] : [],
          tags: lead.tags,
          assignedToId: lead.assignedToId,
          createdById: by.access.userId,
          teamIds: lead.teamIds,
          collaboratorIds: lead.collaboratorIds,
        },
      });
      contactId = contact.id;
      const subject = { type: "contact", id: contactId, label: contact.name };
      await recordChange(db, by.workspaceId, by.actor, "created", subject, { fromLead: { from: null, to: lead.name } });
    }
    const became = await makeOthers(db, by, lead, contactId, input);
    await db.lead.update({ where: { id }, data: { status: "CONVERTED", contactId, convertedAt: new Date(), became } });
    await db.supportTicket.updateMany({ where: { leadId: id }, data: { contactId } });
    await recordChange(
      db,
      by.workspaceId,
      by.actor,
      "converted",
      { type: "lead", id, label: lead.name },
      { status: { from: lead.status, to: "CONVERTED" } },
    );
    return { contactId, became };
  });
  for (const { slug, id: made } of became) await rematch(by, DEFINITIONS[slug], [made]);
  return { contactId };
}

/** The request, property and deal that were asked for, with the lead's details and people. */
async function makeOthers(
  db: Tx,
  by: By,
  lead: Lead,
  contactId: string,
  { request, property, deal }: z.input<typeof convertInput>,
): Promise<Became> {
  const became: Became = [];
  const agent = lead.assignedToId;
  const people = {
    ...(agent && (agent === by.access.userId || reaches(by.access, "assign", agent)) && { assignedToId: agent }),
    ...(lead.teamIds.length && { teamIds: lead.teamIds }),
  };
  const budget = lead.budget?.toString() ?? null;
  if (request) {
    const row = await create(db, by, DEFINITIONS.requests, {
      ...{ ...people, contactId, areas: lead.areas, priceMax: budget, tags: lead.tags },
      purpose: lead.wants === "RENT" ? "RENT" : "SALE",
      notes: [lead.message, lead.timeline].filter(Boolean).join("\n\n") || null,
    });
    became.push({ slug: "requests", id: row.id });
  }
  let propertyId = lead.propertyId && (await linked(db, by.access, "properties", [lead.propertyId]))[0]?.id;
  if (property) {
    const row = await create(db, by, DEFINITIONS.properties, {
      ...{ ...people, name: property.name, area: property.area ?? lead.areas[0] ?? null, price: budget, ownerIds: [contactId] },
      purpose: lead.wants === "LET" ? "RENT" : "SALE",
    });
    propertyId = row.id;
    became.push({ slug: "properties", id: row.id });
  }
  if (deal) {
    const type = lead.wants ? TYPE_OF_WANT[lead.wants] : "buyer";
    const row = await createDealIn(db, by, {
      ...{ ...people, name: propertyId ? null : lead.name, propertyId: propertyId || null, value: budget },
      ...{ source: lead.source, tags: lead.tags, pipelineId: deal.pipelineId, contacts: [{ contactId, part: type }] },
    });
    became.push({ slug: "deals", id: row.id });
  }
  return became;
}
