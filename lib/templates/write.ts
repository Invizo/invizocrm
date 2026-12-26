import { z } from "zod";
import { may, readableWhere } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden, invalid } from "@/lib/http/errors";
import { LIVE } from "@/lib/properties/rules";
import { mailPerson, mayContact } from "@/lib/records/consent";
import type { RecordDefinition } from "@/lib/records/definitions";
import { factsOf, findReadable, mayRead, type By } from "@/lib/records/engine";
import { fillBlocks, fillText, textsOf, usedFields, type FieldValues, type MailBlock } from "@/lib/templates/blocks";
import { FIELD_NAMES } from "@/lib/templates/fields";
import { renderBlocks } from "@/lib/templates/render";
import { checkFields, mailDraft, readTemplate } from "@/lib/templates/store";
import { templateFacts } from "@/lib/templates/values";
import { getT } from "@/lib/i18n/server";

export const mailInput = mailDraft.superRefine(checkFields);
type MailInput = z.infer<typeof mailInput>;
export type MailPreview = { subject: string; html: string; text: string; missing: string[] };
export type MailStart = MailInput & {
  to: string | null;
  blocked: "no_email" | "no_consent" | "no_access" | null;
  homes: { id: string; name: string }[];
};

const NO_HOME = "homes";

/** Fills the values in and says what is missing. A homes block without a choice takes the home of the record. */
function filled(input: MailInput, values: FieldValues, propertyId: string | null): MailInput & { missing: string[] } {
  const blocks = fillBlocks(input.blocks, values).map((block): MailBlock =>
    block.type === "homes" && !block.ids.length && propertyId ? { ...block, ids: [propertyId] } : block,
  );
  const subject = fillText(input.subject, values);
  const missing = usedFields([subject, ...textsOf(blocks)]);
  if (blocks.some((block) => block.type === "homes" && !block.ids.length)) missing.push(NO_HOME);
  return { subject, blocks, missing };
}

const homeIds = (blocks: readonly MailBlock[]) => [
  ...new Set(blocks.flatMap((block) => (block.type === "homes" ? block.ids : []))),
];
/** Only homes this person may see and that are still on offer. */
async function homesOf(db: Tx, by: By, blocks: readonly MailBlock[]) {
  const ids = homeIds(blocks);
  const homes = await db.property.findMany({
    where: { AND: [{ id: { in: ids }, status: { in: [...LIVE] } }, readableWhere(by.access, "property")] },
    select: { id: true, name: true },
  });
  return { homes, complete: homes.length === ids.length };
}

/** Marks what is still in brackets, in the text of the page and never inside its tags. */
const marked = (html: string) =>
  html
    .split(/(<[^>]+>)/)
    .map((part) =>
      part.startsWith("<")
        ? part
        : part.replace(/\{[a-z]+\.[a-z_]+\}/g, (name) => `<mark style="background:#FEF08A;color:#713F12">${name}</mark>`),
    )
    .join("");

async function footerOf(db: Tx, by: By): Promise<string> {
  const { name } = await db.workspace.findFirstOrThrow({ select: { name: true } });
  return `Sent by ${by.actor.name}, ${name}`;
}

async function personOf(db: Tx, by: By, definition: RecordDefinition, id: string) {
  const row = await findReadable(db, by.access, definition, id);
  const lead = definition.type === "lead";
  const readable = mayRead(by.access, definition, lead ? "email" : "emails");
  const to = readable ? ((lead ? (row.email as string | null) : (row.emails as string[])[0]) ?? null) : null;
  const allowed = may(by.access, definition.type, "edit", factsOf(row)) && readable && (lead || definition.type === "contact");
  const blocked = !allowed ? "no_access" : !to ? "no_email" : (await mayContact(db, "EMAIL", to)) ? null : "no_consent";
  const facts = await templateFacts(db, { type: definition.type, id }, by.actor.id);
  // What this person may not read about someone does not come in through a template either.
  if (!readable) facts.values["contact.email"] = null;
  if (!mayRead(by.access, definition, lead ? "phone" : "phones")) facts.values["contact.phone"] = null;
  return { ...{ row, to, facts }, blocked: blocked as MailStart["blocked"] };
}

/** What the writing window opens with: the chosen template with the values of this person, or an empty message. */
export const startMail = (by: By, definition: RecordDefinition, id: string, templateId: string | null): Promise<MailStart> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { to, blocked, facts } = await personOf(db, by, definition, id);
    const template = templateId ? await readTemplate(by, templateId, ["EMAIL"]) : null;
    const draft = template
      ? filled({ subject: template.subject ?? "", blocks: template.blocks }, facts.values, facts.propertyId)
      : { subject: "", blocks: [{ type: "text" as const, text: "" }] };
    const { homes } = await homesOf(db, by, draft.blocks);
    const seen = new Set(homes.map((home) => home.id));
    const blocks = draft.blocks.map((block) =>
      block.type === "homes" ? { ...block, ids: block.ids.filter((home) => seen.has(home)) } : block,
    );
    return { ...{ to, blocked, homes }, subject: draft.subject, blocks };
  });

export const previewMail = (by: By, definition: RecordDefinition, id: string, input: MailInput): Promise<MailPreview> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { facts } = await personOf(db, by, definition, id);
    const { subject, blocks, missing } = filled(input, facts.values, facts.propertyId);
    if (!(await homesOf(db, by, blocks)).complete) throw conflict("not_live", "One of the homes is no longer available.");
    const { html, text } = await renderBlocks(db, blocks, await footerOf(db, by));
    return { subject, missing, text, html: marked(html) };
  });

/** Sends what an agent wrote to one person. Runs only when they press Send. */
export async function sendMail(by: By, definition: RecordDefinition, id: string, input: MailInput): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const { row, to, blocked, facts } = await personOf(db, by, definition, id);
    if (blocked === "no_consent") throw conflict("no_consent", "This person does not want emails.");
    if (blocked === "no_email") throw conflict("no_email", "There is no email address.");
    if (blocked || !to) throw forbidden();
    const { subject, blocks, missing } = filled(input, facts.values, facts.propertyId);
    if (missing.length) {
      const names = missing.map((name) => (name === NO_HOME ? "a home" : name)).join(", ");
      throw invalid(`Fill in what is missing first: ${names}.`, {});
    }
    const { homes, complete } = await homesOf(db, by, blocks);
    if (!complete) throw conflict("not_live", "One of the homes is no longer available.");
    const footer = await footerOf(db, by);
    const words = blocks.flatMap((block) => ("text" in block ? [block.text] : [])).join("\n\n");
    await recordChange(
      db,
      by.workspaceId,
      by.actor,
      "emailed",
      { type: definition.type, id, label: row.name },
      {
        subject: { from: null, to: subject },
        message: { from: null, to: words },
        ...(homes.length && { homes: { from: null, to: homes.map((home) => home.name) } }),
      },
    );
    await mailPerson(
      db,
      by.workspaceId,
      { to, subject, content: { kind: "blocks", blocks, footer, replyTo: facts.values["agent.email"] ?? undefined } },
      { purpose: "written", by: by.actor, record: { type: definition.type, id } },
    );
  });
}

/** A template as it will look, with made-up values where a record would give the real ones. */
export const previewTemplate = (by: By, input: MailInput): Promise<MailPreview> =>
  workspaceTx(by.workspaceId, async (db) => {
    const t = await getT("templates");
    const { values } = await templateFacts(db, { type: "none", id: "" }, by.actor.id);
    const example = Object.fromEntries(
      FIELD_NAMES.map((name) => [name, values[name] ?? t(`example_${name.replace(".", "_")}` as "example_contact_name")]),
    );
    const home = await db.property.findFirst({
      where: { AND: [{ status: { in: [...LIVE] } }, readableWhere(by.access, "property")] },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    const { subject, blocks, missing } = filled(input, example, home?.id ?? null);
    const { html, text } = await renderBlocks(db, blocks, await footerOf(db, by));
    return { ...{ subject, missing, text }, html: marked(html) };
  });
