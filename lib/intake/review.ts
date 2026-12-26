import type { EnquiryStatus } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { levelOf, mayCreate } from "@/lib/access/permissions";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { conflict, forbidden, notFound } from "@/lib/http/errors";
import type { Found, Original, Unread } from "@/lib/intake/readers";
import { addOutsideLead } from "@/lib/records/leads";

type By = Pick<CrmContext, "workspaceId" | "access" | "actor">;

/** An enquiry that nobody could read belongs to nobody yet, so only people who see all leads look at them. */
export const mayReview = (access: By["access"]): boolean =>
  access.admin || (levelOf(access, "lead", "read") === "all" && mayCreate(access, "lead"));

export type EnquiryRow = {
  id: string;
  status: EnquiryStatus;
  via: string;
  sender: string | null;
  subject: string | null;
  text: string;
  files: string[];
  reason: Unread | null;
  values: Partial<Found>;
  leadId: string | null;
  handledBy: string | null;
  receivedAt: string;
};
export type EnquiryList = { waiting: number; rows: EnquiryRow[] };
const SHOWN = { waiting: ["REVIEW", "NEW"], done: ["LEAD", "DOUBLE", "DISMISSED"] } as const;
export type Shown = keyof typeof SHOWN;

export async function listEnquiries(by: By, shown: Shown): Promise<EnquiryList> {
  if (!mayReview(by.access)) throw forbidden();
  const db = workspaceDb(by.workspaceId);
  const [waiting, rows] = await Promise.all([
    db.enquiry.count({ where: { status: "REVIEW" } }),
    db.enquiry.findMany({ where: { status: { in: [...SHOWN[shown]] } }, orderBy: { receivedAt: "desc" }, take: 100 }),
  ]);
  return {
    waiting,
    rows: rows.map((row) => {
      const original = row.original as Original;
      const text = original.json === undefined ? original.text || original.xml || "" : JSON.stringify(original.json, null, 2);
      return {
        ...{ id: row.id, status: row.status, via: row.via, sender: row.sender, subject: row.subject, leadId: row.leadId },
        ...{ text: text.slice(0, 20_000), files: original.files ?? [], reason: row.reason as Unread | null },
        ...{ values: row.values as Partial<Found>, handledBy: row.handledByName, receivedAt: row.receivedAt.toISOString() },
      };
    }),
  };
}

export const enquiryDecision = z.discriminatedUnion("do", [
  z.object({
    do: z.literal("lead"),
    name: z.string().trim().min(1, "Enter a name.").max(200),
    email: z.string().trim().max(200).default(""),
    phone: z.string().trim().max(40).default(""),
    message: z.string().trim().max(3000).default(""),
    propertyId: z.string().max(40).nullish(),
  }),
  z.object({ do: z.literal("dismiss") }),
]);

export async function decideEnquiry(
  by: By,
  id: string,
  input: z.infer<typeof enquiryDecision>,
): Promise<{ leadId: string | null }> {
  if (!mayReview(by.access)) throw forbidden();
  return workspaceTx(by.workspaceId, async (db) => {
    const handled = { handledByName: by.actor.name, handledAt: new Date() };
    // Whoever is first decides; the row is locked by this change until the lead exists.
    const { count } = await db.enquiry.updateMany({ where: { id, status: "REVIEW" }, data: { status: "DISMISSED", ...handled } });
    if (!count) {
      if (await db.enquiry.findFirst({ where: { id } })) throw conflict("handled", "Somebody dealt with this enquiry already.");
      throw notFound("This enquiry");
    }
    if (input.do === "dismiss") return { leadId: null };
    const { name, email, phone, message, propertyId } = input;
    const home = propertyId ? await db.property.findFirst({ where: { id: propertyId } }) : null;
    if (propertyId && !home) throw notFound("This property");
    const { sender } = await db.enquiry.findUniqueOrThrow({ where: { id } });
    const workspace = await db.workspace.findFirstOrThrow({ select: { id: true, country: true } });
    const lead = await addOutsideLead(db, workspace, by.actor, {
      values: { name, email, phone, message, source: sender?.split("@").pop()?.slice(0, 60) ?? "Enquiry" },
      ...{ propertyId: home?.id ?? null, propertyAgentId: home?.assignedToId ?? null },
    });
    await db.enquiry.update({ where: { id }, data: { status: "LEAD", leadId: lead.id } });
    return { leadId: lead.id };
  });
}

export const countWaiting = (workspaceId: string) => workspaceDb(workspaceId).enquiry.count({ where: { status: "REVIEW" } });
