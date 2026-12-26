import { z } from "zod";
import { may } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden } from "@/lib/http/errors";
import { mayContact } from "@/lib/records/consent";
import type { RecordDefinition } from "@/lib/records/definitions";
import { factsOf, findReadable, mayRead, type By } from "@/lib/records/engine";

/**
 * Opens a prepared message in the agent's own WhatsApp. No provider is involved and the CRM never learns whether it
 * was sent, so it only writes down that WhatsApp was opened.
 */
export type WhatsappStart = {
  numbers: string[];
  blocked: "no_access" | "no_number" | "incomplete" | "no_consent" | null;
};
export const whatsappInput = z.object({
  number: z.string().max(40),
  text: z.string().trim().min(1, "Write a message first.").max(2000),
});

const COMPLETE = /^\+[1-9]\d{6,14}$/;

async function personOf(db: Tx, by: By, definition: RecordDefinition, id: string) {
  const row = await findReadable(db, by.access, definition, id);
  const field = definition.type === "lead" ? "phone" : "phones";
  const isPerson = definition.type === "lead" || definition.type === "contact";
  if (!isPerson || !may(by.access, definition.type, "edit", factsOf(row)) || !mayRead(by.access, definition, field))
    return { row, start: { numbers: [], blocked: "no_access" } satisfies WhatsappStart as WhatsappStart };
  const all = (definition.type === "lead" ? [row.phone] : ((row.phones as string[] | undefined) ?? [])).filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  // Without the country in front, WhatsApp would open a chat with somebody else.
  const complete = all.filter((value) => COMPLETE.test(value));
  const numbers: string[] = [];
  for (const value of complete) if (await mayContact(db, "WHATSAPP", value)) numbers.push(value);
  const blocked = numbers.length ? null : complete.length ? "no_consent" : all.length ? "incomplete" : "no_number";
  return { row, start: { numbers, blocked } satisfies WhatsappStart as WhatsappStart };
}

export const startWhatsapp = (by: By, definition: RecordDefinition, id: string): Promise<WhatsappStart> =>
  workspaceTx(by.workspaceId, async (db) => (await personOf(db, by, definition, id)).start);

export async function noteWhatsappOpened(
  by: By,
  definition: RecordDefinition,
  id: string,
  { number, text }: z.infer<typeof whatsappInput>,
): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const { row, start } = await personOf(db, by, definition, id);
    if (start.blocked === "no_consent") throw conflict("no_consent", "This person does not want to be contacted on WhatsApp.");
    if (start.blocked === "no_access") throw forbidden();
    if (!start.numbers.includes(number)) throw conflict("number_changed", "This number changed. Open the window again.");
    const subject = { type: definition.type, id: row.id, label: row.name };
    await recordChange(db, by.workspaceId, by.actor, "whatsapp_opened", subject, {
      phone: { from: null, to: number },
      text: { from: null, to: text },
    });
  });
}
