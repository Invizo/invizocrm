import { Prisma } from "@prisma/client";
import { z } from "zod";
import { permission } from "@/lib/access/permissions";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { findEditable } from "@/lib/deals/deals";
import { SHARE_KINDS } from "@/lib/deals/words";
import { diff, recordChange } from "@/lib/history/record";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { DEFINITIONS } from "@/lib/records/definitions";
import { findReadable, type By, type Row } from "@/lib/records/engine";

const { Decimal } = Prisma;
type Decimal = Prisma.Decimal;

export type ShareView = {
  id: string;
  kind: string;
  userId: string | null;
  name: string | null;
  percent: string;
  /** Null while the deal has no price to take a percentage of. */
  expected: string | null;
  paidAmount: string;
  paidOn: string | null;
};
export type CommissionView = {
  /** Someone without the right to see commission gets their own share and nothing about the rest. */
  all: boolean;
  mayEdit: boolean;
  currency: string;
  /** Only with `all`. */
  rate: string | null;
  amount: string | null;
  total: string | null;
  shares: ShareView[];
};

/** A fixed amount, or a percentage of what the deal closed for, else of what it is worth now. */
function totalOf(commission: { rate: Decimal | null; amount: Decimal | null }, deal: Row): Decimal | null {
  if (commission.amount) return commission.amount;
  const price = (deal.finalPrice ?? deal.value) as Decimal | null;
  return commission.rate && price ? price.mul(commission.rate).div(100).toDecimalPlaces(2) : null;
}

export async function readCommission(by: By, dealId: string): Promise<CommissionView | null> {
  const db = workspaceDb(by.workspaceId);
  const deal = await findReadable(db, by.access, DEFINITIONS.deals, dealId);
  const all = permission(by.access, "commission");
  const commission = await db.commission.findFirst({
    where: { dealId },
    include: { shares: { where: all ? {} : { userId: by.access.userId }, orderBy: { position: "asc" } } },
  });
  const mayEdit = all && (await findEditable(db, by, dealId).then(Boolean, () => false));
  const currency = String(deal.currency);
  if (!commission) return all ? { all, mayEdit, currency, rate: null, amount: null, total: null, shares: [] } : null;
  if (!all && !commission.shares.length) return null;
  const total = totalOf(commission, deal);
  return {
    ...{ all, mayEdit, currency },
    rate: all ? (commission.rate?.toString() ?? null) : null,
    amount: all ? (commission.amount?.toString() ?? null) : null,
    total: all ? (total?.toFixed(2) ?? null) : null,
    shares: commission.shares.map((share) => ({
      ...{ id: share.id, kind: share.kind, userId: share.userId, name: share.name },
      percent: share.percent.toString(),
      expected: total?.mul(share.percent).div(100).toFixed(2) ?? null,
      paidAmount: share.paidAmount.toFixed(2),
      paidOn: share.paidOn?.toISOString() ?? null,
    })),
  };
}

const plain = (value: unknown) => String(value ?? "").replace(/[\s,]/g, "");
const percent = z
  .union([z.string().max(20), z.number()])
  .transform(plain)
  .refine(
    (value) => /^\d{1,3}(\.\d{1,3})?$/.test(value) && Number(value) > 0 && Number(value) <= 100,
    "Enter a percentage up to 100.",
  );
const money = z
  .union([z.string().max(30), z.number()])
  .transform(plain)
  .refine((value) => /^\d{1,12}(\.\d{1,2})?$/.test(value), "Enter an amount, for example 4500.");

export const commissionInput = z.object({
  /** One of the two. */
  rate: percent.nullable().default(null),
  amount: money.nullable().default(null),
  shares: z
    .array(
      z.object({
        kind: z.enum(SHARE_KINDS),
        userId: z.string().max(40).nullable().default(null),
        name: z.string().trim().max(200).nullable().default(null),
        percent,
        paidAmount: money.default("0"),
        paidOn: z.iso
          .date("Choose a day.")
          .transform((value) => new Date(value))
          .nullable()
          .default(null),
      }),
    )
    .min(1, "Add who gets the commission.")
    .max(30),
});

/** "95 percent" is not a split: the answer says how much is missing or too much. */
export function checkSplit(percents: readonly string[]): string | null {
  const sum = percents.reduce((total, entry) => total.add(entry), new Decimal(0));
  if (sum.eq(100)) return null;
  const off = sum.sub(100).abs().toString();
  return sum.lt(100)
    ? `The shares add up to ${sum} percent. ${off} percent is missing.`
    : `The shares add up to ${sum} percent. That is ${off} percent too much.`;
}

export async function saveCommission(by: By, dealId: string, input: z.infer<typeof commissionInput>): Promise<void> {
  if (!permission(by.access, "commission")) throw forbidden();
  const errors: Record<string, string> = {};
  if ((input.rate === null) === (input.amount === null)) errors.rate = "Enter a percentage or a fixed amount.";
  for (const [index, share] of input.shares.entries()) {
    if (share.kind === "agent" && !share.userId) errors[`shares.${index}.userId`] = "Choose an agent.";
    if (share.kind === "partner" && !share.name) errors[`shares.${index}.name`] = "Enter a name.";
  }
  const split = checkSplit(input.shares.map((share) => share.percent));
  if (split) errors.shares = split;
  if (Object.keys(errors).length) throw invalid(split ?? "Check the marked fields.", errors);
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    const deal = await findEditable(db, by, dealId);
    const members = await db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } });
    const names = new Map(members.map((member) => [member.userId, member.user.name]));
    const shares = input.shares.map((share, position) => ({
      ...{ ...share, position, dealId, workspaceId },
      userId: share.kind === "agent" ? share.userId : null,
      name: share.kind === "partner" ? share.name : null,
    }));
    if (shares.some((share) => share.userId && !names.has(share.userId))) throw notFound("One of these people");
    const before = await db.commission.findFirst({ where: { dealId }, include: { shares: { orderBy: { position: "asc" } } } });
    const { rate, amount } = input;
    await db.commission.upsert({
      where: { dealId },
      create: { dealId, workspaceId, rate, amount },
      update: { rate, amount },
    });
    await db.commissionShare.deleteMany({ where: { dealId } });
    await db.commissionShare.createMany({ data: shares });
    const words = (rows: { kind: string; userId: string | null; name: string | null; percent: unknown }[] = []) =>
      rows.map((row) => `${names.get(row.userId ?? "") ?? row.name ?? "Agency"} ${row.percent}%`);
    const paid = (rows: { paidAmount: unknown }[] = []) =>
      rows.reduce((sum, row) => sum.add(String(row.paidAmount)), new Decimal(0)).toFixed(2);
    const changes = diff(
      { rate: before?.rate, amount: before?.amount, split: words(before?.shares), paid: paid(before?.shares) },
      { rate, amount: amount && new Decimal(amount), split: words(shares), paid: paid(shares) },
    );
    // Its own kind of record in the history: who may read the deal may not read this.
    if (Object.keys(changes).length)
      await recordChange(
        db,
        workspaceId,
        by.actor,
        before ? "updated" : "created",
        { type: "commission", id: dealId, label: deal.name },
        changes,
      );
  });
}
