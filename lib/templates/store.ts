import type { MessageTemplate, Prisma } from "@prisma/client";
import { z } from "zod";
import { maySettings } from "@/lib/access/permissions";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { forbidden, notFound } from "@/lib/http/errors";
import type { By } from "@/lib/records/engine";
import { mailBlocks, textsOf, unknownFields, type MailBlock } from "@/lib/templates/blocks";

/** The channels whose templates are written here. Those for WhatsApp are made and approved at the provider. */
export const TEMPLATE_CHANNELS = ["EMAIL", "SMS"] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];
/** The longest text message: ten parts of the plain alphabet. */
export const MOST_SMS = 1530;

export type TemplateView = {
  id: string;
  name: string;
  channel: TemplateChannel;
  subject: string | null;
  blocks: MailBlock[];
  shared: boolean;
  mayEdit: boolean;
  updatedBy: string;
  updatedAt: string;
};

/** Refuses names that are not on the list, so nothing in brackets can reach a person. */
export function checkFields(value: { subject: string; blocks: MailBlock[] }, context: z.RefinementCtx): void {
  const check = (path: (string | number)[], texts: string[]) => {
    const unknown = unknownFields(texts);
    if (unknown.length) context.addIssue({ code: "custom", path, message: `There is no value called ${unknown.join(", ")}.` });
  };
  check(["subject"], [value.subject]);
  value.blocks.forEach((block, index) => check(["blocks", index, block.type === "button" ? "label" : "text"], textsOf([block])));
}

export const mailDraft = z.object({
  subject: z.string().trim().min(1, "Enter a subject.").max(200),
  blocks: mailBlocks,
});
export const templateInput = mailDraft
  .extend({
    name: z.string().trim().min(1, "Enter a name.").max(120),
    shared: z.boolean(),
    channel: z.enum(TEMPLATE_CHANNELS).default("EMAIL"),
    subject: z.string().trim().max(200),
  })
  .superRefine((value, context) => {
    checkFields(value, context);
    const { channel, subject, blocks } = value;
    if (channel === "EMAIL") {
      if (!subject) context.addIssue({ code: "custom", path: ["subject"], message: "Enter a subject." });
      return;
    }
    const [block, ...rest] = blocks;
    const path = ["blocks", 0, "text"];
    if (block?.type !== "text" || rest.length) context.addIssue({ code: "custom", path, message: "A text message is one text." });
    else if (block.text.length > MOST_SMS)
      context.addIssue({ code: "custom", path, message: `A text message has at most ${MOST_SMS} characters.` });
  });

const mayShare = (by: Pick<By, "access">) => maySettings(by.access, "workspace");
/** Your own and the ones for everyone. */
const usable = (
  by: Pick<By, "actor">,
  channels: readonly TemplateChannel[] = TEMPLATE_CHANNELS,
): Prisma.MessageTemplateWhereInput => ({
  channel: { in: [...channels] },
  OR: [{ ownerId: null }, { ownerId: by.actor.id ?? "" }],
});
const viewOf = (by: By, row: MessageTemplate): TemplateView => ({
  ...{
    id: row.id,
    name: row.name,
    channel: row.channel as TemplateChannel,
    subject: row.subject,
    blocks: mailBlocks.catch([]).parse(row.blocks),
  },
  ...{ shared: row.ownerId === null, mayEdit: row.ownerId !== null || mayShare(by) },
  ...{ updatedBy: row.updatedByName, updatedAt: row.updatedAt.toISOString() },
});

export async function listTemplates(by: By): Promise<{ templates: TemplateView[]; mayShare: boolean }> {
  const rows = await workspaceDb(by.workspaceId).messageTemplate.findMany({
    where: usable(by),
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 500,
  });
  return { templates: rows.map((row) => viewOf(by, row)), mayShare: mayShare(by) };
}

/** One template, of these channels only. */
export async function readTemplate(
  by: By,
  id: string,
  channels: readonly TemplateChannel[] = TEMPLATE_CHANNELS,
): Promise<TemplateView> {
  const row = await workspaceDb(by.workspaceId).messageTemplate.findFirst({ where: { AND: [{ id }, usable(by, channels)] } });
  if (!row) throw notFound("This template");
  return viewOf(by, row);
}

const subjectOf = (row: Pick<MessageTemplate, "id" | "name">) => ({ type: "template", id: row.id, label: row.name });

export async function saveTemplate(by: By, id: string | null, input: z.infer<typeof templateInput>): Promise<{ id: string }> {
  const { name, blocks, shared } = input;
  return workspaceTx(by.workspaceId, async (db) => {
    const before = id ? await db.messageTemplate.findFirst({ where: { AND: [{ id }, usable(by, [input.channel])] } }) : null;
    if (id && !before) throw notFound("This template");
    // Giving one to everyone, and taking it away again, both change what others work with.
    if ((shared || before?.ownerId === null) && !mayShare(by))
      throw forbidden("Only an admin can change templates for everyone.");
    const subject = input.channel === "EMAIL" ? input.subject : null;
    const data = { ...{ name, subject, blocks }, ownerId: shared ? null : by.actor.id, updatedByName: by.actor.name };
    const row = before
      ? await db.messageTemplate.update({ where: { id: before.id }, data })
      : await db.messageTemplate.create({ data: { ...data, workspaceId: by.workspaceId, channel: input.channel } });
    if (shared) await recordChange(db, by.workspaceId, by.actor, before ? "updated" : "created", subjectOf(row), {});
    return { id: row.id };
  });
}

export async function deleteTemplate(by: By, id: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const row = await db.messageTemplate.findFirst({ where: { AND: [{ id }, usable(by)] } });
    if (!row) throw notFound("This template");
    if (row.ownerId === null && !mayShare(by)) throw forbidden("Only an admin can change templates for everyone.");
    await db.messageTemplate.delete({ where: { id } });
    if (row.ownerId === null) await recordChange(db, by.workspaceId, by.actor, "deleted", subjectOf(row), {});
  });
}
