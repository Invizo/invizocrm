import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { workspaceTx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { VISITOR_LANGUAGES } from "@/lib/i18n/locales";
import { isCountry, isCurrency, isTimeZone } from "@/lib/regions";

export const workspaceFields = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(120),
  timeZone: z.string().refine(isTimeZone, "Choose a time zone."),
  country: z.string().refine(isCountry, "Choose a country."),
  currency: z.string().refine(isCurrency, "Choose a currency."),
  areaUnit: z.enum(["sqft", "sqm"]),
  weekStart: z.union([z.literal(1), z.literal(6), z.literal(7)]).optional(),
  postalCodeFirst: z.boolean().optional(),
});
/** Minutes before an event, at most three reminders each. */
const reminders = z
  .array(
    z
      .number()
      .int()
      .min(5)
      .max(14 * 1440),
  )
  .max(3, "Choose up to three.");
/** Minutes after midnight in the workspace's time zone. Null: no quiet hours. */
const minuteOfDay = z.number().int().min(0).max(1439).nullable();
/** What visitors can read the public pages in. The first is the agency's own. */
const visitorLanguages = z
  .array(z.enum(VISITOR_LANGUAGES))
  .min(1, "Choose at least one language.")
  .refine((list) => new Set(list).size === list.length, "Choose each language once.");
export const workspaceUpdate = workspaceFields
  .extend({ remindAgents: reminders, remindContacts: reminders, quietFrom: minuteOfDay, quietTo: minuteOfDay, visitorLanguages })
  .partial()
  .refine((value) => (value.quietFrom == null) === (value.quietTo == null), {
    message: "Enter both times, or leave both empty.",
    path: ["quietTo"],
  });

export async function updateWorkspace(
  by: Pick<CrmContext, "workspaceId" | "actor">,
  input: z.infer<typeof workspaceUpdate>,
): Promise<void> {
  await workspaceTx(by.workspaceId, async (tx) => {
    const before = await tx.workspace.findUniqueOrThrow({ where: { id: by.workspaceId } });
    const changes = diff(before, input);
    if (Object.keys(changes).length === 0) return;
    await tx.workspace.update({ where: { id: by.workspaceId }, data: input });
    await recordChange(
      tx,
      by.workspaceId,
      by.actor,
      "settings",
      { type: "workspace", id: by.workspaceId, label: before.name },
      changes,
    );
  });
}
