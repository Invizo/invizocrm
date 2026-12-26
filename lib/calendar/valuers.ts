/**
 * Who visits an owner to value a home. A person is marked as someone who values homes, with the areas and the kinds
 * of home they do. When several people fit one address they take turns, so new valuations are shared evenly.
 */
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { invalid } from "@/lib/http/errors";
import { PROPERTY_TYPES } from "@/lib/records/definitions";

/** Where the home is, in the owner's words: the street with its number, and the postal code, district and town. */
export type VisitAddress = { street: string; place: string };
/** What an owner said before a valuation. It is kept on the visit for the person who goes there. */
export type VisitFacts = VisitAddress & {
  type?: string | null;
  reason?: "sell" | "let" | null;
  /** What they said about the home, in their words. */
  about?: string | null;
  /** When they want to sell or let, in their words. */
  timeline?: string | null;
};

export const addressLine = ({ street, place }: VisitAddress) => [street, place].filter(Boolean).join(", ");

/** Lower case, without accents and marks, words apart by one space. */
export const plainWords = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

/** Whether an area the agency wrote down is named in what an owner said about where the home is. */
export function inArea(area: string, place: string): boolean {
  const key = plainWords(area);
  const words = plainWords(place).split(" ").filter(Boolean);
  if (!key) return false;
  // An area with a number in it is the start of a postal code, written with or without a space.
  if (/\p{N}/u.test(key)) {
    const code = key.replace(/ /g, "");
    return words.some((word, at) => `${word}${words[at + 1] ?? ""}`.startsWith(code));
  }
  return ` ${words.join(" ")} `.includes(` ${key} `);
}

type Marked = { userId: string; areas: string[] | null; types: string[] };

/**
 * The people who value homes and where each of them does. Someone without areas of their own has the areas that lead
 * assignment gives them, and without those they go everywhere (null).
 */
async function marked(db: Tx): Promise<Marked[]> {
  const members = await db.membership.findMany({
    where: { valuesHomes: true, deactivatedAt: null },
    select: { userId: true, valuationAreas: true, valuationTypes: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (!members.length) return [];
  const rules = await db.leadRules.findFirst();
  const byArea = rules?.rule === "BY_AREA" ? Object.entries(rules.areas as Record<string, string>) : [];
  return members.map(({ userId, valuationAreas, valuationTypes }) => {
    const led = byArea.filter(([, agent]) => agent === userId).map(([area]) => area);
    return { userId, areas: valuationAreas.length ? valuationAreas : led.length ? led : null, types: valuationTypes };
  });
}

/** How far back valuations count when people take turns. */
const SHARED_OVER_DAYS = 90;

/**
 * The same people, the one whose turn it is first: whoever got the fewest valuations lately, then whoever got one
 * longest ago. Cancelled visits do not count. Call it under `lockAgents` when the answer decides a booking.
 */
export async function inTurn(db: Tx, userIds: readonly string[], now = new Date()): Promise<string[]> {
  if (userIds.length < 2) return [...userIds];
  const visits = await db.event.findMany({
    where: {
      type: "VALUATION",
      status: { not: "CANCELLED" },
      createdAt: { gte: new Date(now.getTime() - SHARED_OVER_DAYS * 86_400_000) },
      agentIds: { hasSome: [...userIds] },
    },
    select: { agentIds: true, createdAt: true },
  });
  const load = new Map(userIds.map((id) => [id, { count: 0, last: 0 }]));
  for (const visit of visits)
    for (const id of visit.agentIds) {
      const entry = load.get(id);
      if (!entry) continue;
      entry.count += 1;
      entry.last = Math.max(entry.last, visit.createdAt.getTime());
    }
  const of = (id: string) => load.get(id)!;
  return [...userIds].sort(
    (a, b) => of(a).count - of(b).count || of(a).last - of(b).last || userIds.indexOf(a) - userIds.indexOf(b),
  );
}

export type Valuers =
  | { found: true; valuers: string[] }
  /** Nobody values homes at all, the address is outside every area, or nobody there does this kind of home. */
  | { found: false; reason: "nobody" | "outside" | "kind" };

/** Who can value a home at this place, in the order of their turn. */
export async function valuersFor(db: Tx, home: { place: string; type?: string | null }, now = new Date()): Promise<Valuers> {
  const all = await marked(db);
  if (!all.length) return { found: false, reason: "nobody" };
  const near = all.filter(({ areas }) => !areas || areas.some((area) => inArea(area, home.place)));
  if (!near.length) return { found: false, reason: "outside" };
  const fit = near.filter(({ types }) => !types.length || !home.type || types.includes(home.type));
  if (!fit.length) return { found: false, reason: "kind" };
  return {
    found: true,
    valuers: await inTurn(
      db,
      fit.map(({ userId }) => userId),
      now,
    ),
  };
}

/** Whether anyone values homes here, so the assistant offers it at all. */
export const hasValuers = async (db: Tx) =>
  (await db.membership.count({ where: { valuesHomes: true, deactivatedAt: null } })) > 0;

// ------------------------------------------------------------------------------------------------ Settings

const area = z.string().trim().min(1).max(60);
export const valuersInput = z.object({
  valuers: z
    .array(
      z.object({
        userId: z.string().max(40),
        areas: z.array(area).max(60).default([]),
        types: z.array(z.enum(PROPERTY_TYPES)).max(PROPERTY_TYPES.length).default([]),
      }),
    )
    .max(200),
});
export type ValuerView = { userId: string; areas: string[]; types: string[] };

export async function readValuers({ db }: Pick<CrmContext, "db">): Promise<ValuerView[]> {
  const members = await db.membership.findMany({
    where: { valuesHomes: true },
    select: { userId: true, valuationAreas: true, valuationTypes: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return members.map(({ userId, valuationAreas, valuationTypes }) => ({ userId, areas: valuationAreas, types: valuationTypes }));
}

export async function saveValuers(
  by: Pick<CrmContext, "workspaceId" | "actor">,
  input: z.infer<typeof valuersInput>,
): Promise<void> {
  const { workspaceId } = by;
  const wanted = new Map(input.valuers.map((valuer) => [valuer.userId, valuer]));
  await workspaceTx(workspaceId, async (db) => {
    const members = await db.membership.findMany({
      select: { id: true, userId: true, valuesHomes: true, user: { select: { name: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if ([...wanted.keys()].some((userId) => !members.some((member) => member.userId === userId)))
      throw invalid("One of these people is not in this workspace.");
    for (const member of members) {
      const valuer = wanted.get(member.userId);
      const areas = [...new Set((valuer?.areas ?? []).map((name) => name.toLowerCase()))];
      await db.membership.update({
        where: { id: member.id },
        data: { valuesHomes: Boolean(valuer), valuationAreas: areas, valuationTypes: [...new Set(valuer?.types ?? [])] },
      });
    }
    const names = (chosen: (member: (typeof members)[number]) => boolean) =>
      members
        .filter(chosen)
        .map((member) => member.user.name)
        .join(", ") || null;
    const [from, to] = [names((member) => member.valuesHomes), names((member) => wanted.has(member.userId))];
    await recordChange(
      db,
      workspaceId,
      by.actor,
      "settings",
      { type: "workspace", id: workspaceId, label: "Valuations" },
      from === to ? {} : { valuers: { from, to } },
    );
  });
}
