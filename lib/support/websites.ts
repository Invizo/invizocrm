import type { SupportLevel } from "@prisma/client";
import { cache } from "react";
import { z } from "zod";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { slugify } from "@/lib/support/markdown";
import { changeWebsiteSlug, takenSlugs, validateSlug } from "@/lib/support/website-slug";

/** A site the business talks to visitors on: it has its own chat window, chatbot, help center and hours. */
export type SupportWebsite = { id: number; name: string; slug: string; archived: boolean; url: string | null };

export const websiteNameSchema = z
  .string()
  .trim()
  .min(1, "Give the website a name.")
  .max(60, "A name has at most 60 characters.");
export const newWebsiteSchema = z.object({
  name: websiteNameSchema,
  url: z
    .union([z.literal(""), z.string().trim().url("Enter a full web address, such as https://example.com.").max(200)])
    .optional(),
});

export class WebsiteError extends Error {
  constructor(
    public code: "name_taken" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "WebsiteError";
  }
}

async function loadWebsites(workspaceId: string): Promise<SupportWebsite[]> {
  const rows = await workspaceDb(workspaceId).website.findMany({
    where: { workspaceId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, name: true, slug: true, archivedAt: true, url: true },
  });
  return rows.map(({ archivedAt, ...row }) => ({ ...row, archived: archivedAt !== null }));
}

/** Every website of the workspace, oldest first, archived ones included. Memoized per server render. */
export const getWebsites = cache(loadWebsites);

/** The saved choice when it is still a live website, else the oldest live one. */
export function resolveWebsite(websites: readonly SupportWebsite[], savedId: number | null | undefined) {
  const live = websites.filter((website) => !website.archived);
  return live.find((website) => website.id === savedId) ?? live[0] ?? null;
}

/** The websites, the live ones, and the one an address without a website opens: the oldest live one. */
export async function getWebsite(workspaceId: string) {
  const websites = await getWebsites(workspaceId);
  return { websites, live: websites.filter((website) => !website.archived), selected: resolveWebsite(websites, null) };
}

async function assertNameFree(workspaceId: string, name: string, exceptId?: number) {
  const clash = await workspaceDb(workspaceId).website.findFirst({
    where: { workspaceId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { name: true },
  });
  if (clash) throw new WebsiteError("name_taken", `Another website is already named "${clash.name}".`);
}

/** The slug is part of the public help center address; a taken one gets a number. */
async function freeSlug(workspaceId: string, name: string) {
  const base = slugify(name) || "website";
  // Old slugs keep leading to their website for good, so they are taken too.
  const taken = await takenSlugs(workspaceId, base);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export async function createWebsite(workspaceId: string, input: z.infer<typeof newWebsiteSchema>) {
  const name = input.name.trim();
  await assertNameFree(workspaceId, name);
  return workspaceDb(workspaceId).website.create({
    data: { workspaceId, name, slug: await freeSlug(workspaceId, name), url: input.url?.trim() || null },
    select: { id: true, name: true },
  });
}

async function assertOwn(workspaceId: string, websiteId: number) {
  const website = await workspaceDb(workspaceId).website.findFirst({
    where: { id: websiteId, workspaceId },
    select: { id: true },
  });
  if (!website) throw new WebsiteError("not_found", "Website not found.");
}

export async function renameWebsite(workspaceId: string, websiteId: number, name: string) {
  await assertOwn(workspaceId, websiteId);
  await assertNameFree(workspaceId, name.trim(), websiteId);
  await workspaceDb(workspaceId).website.update({ where: { id: websiteId }, data: { name: name.trim() } });
}

/** Archiving stops the chat window and the public help center; conversations stay in the inbox and the website can be restored. */
export async function setArchived(workspaceId: string, websiteId: number, archived: boolean) {
  await assertOwn(workspaceId, websiteId);
  await workspaceDb(workspaceId).website.update({ where: { id: websiteId }, data: { archivedAt: archived ? new Date() : null } });
}

/** Live websites this member is responsible for. Empty means they follow every website. */
export async function responsibleWebsiteIds(workspaceId: string, userId: string) {
  const rows = await workspaceDb(workspaceId).supportWebsiteMember.findMany({
    where: { workspaceId, userId, website: { archivedAt: null } },
    select: { websiteId: true },
  });
  return rows.map((row) => row.websiteId);
}

/** Active people who may answer: admins, and members with a support level. */
export function supportPeople(workspaceId: string) {
  return { workspaceId, deactivatedAt: null, OR: [{ kind: "ADMIN" as const }, { supportLevel: { not: null } }] };
}

/** Replaces the responsible people of one website. False when someone chosen has no support access. */
export async function setResponsible(workspaceId: string, websiteId: number, userIds: string[]) {
  const chosen = [...new Set(userIds)];
  return workspaceTx(workspaceId, async (tx) => {
    const website = await tx.website.findFirst({ where: { id: websiteId, workspaceId }, select: { id: true } });
    if (!website) throw new WebsiteError("not_found", "Website not found.");
    const members = await tx.membership.count({ where: { ...supportPeople(workspaceId), userId: { in: chosen } } });
    if (members !== chosen.length) return false;
    await tx.supportWebsiteMember.deleteMany({ where: { websiteId, userId: { notIn: chosen } } });
    await tx.supportWebsiteMember.createMany({
      data: chosen.map((userId) => ({ workspaceId, websiteId, userId })),
      skipDuplicates: true,
    });
    return true;
  });
}

export type WebsiteOverview = SupportWebsite & {
  /** At least one conversation has come in through the chat window. */
  widgetUsed: boolean;
  botOn: boolean;
  open: number;
  responsible: { id: string; name: string }[];
};

export type WebsiteMember = { id: string; name: string; isAdmin: boolean; level: SupportLevel | null };

/** The Websites page: each website's setup state, open conversations and responsible people, plus who can be chosen. */
export async function loadWebsiteOverview(workspaceId: string) {
  const db = workspaceDb(workspaceId);
  const websites = await loadWebsites(workspaceId);
  const ids = websites.map((website) => website.id);
  const [chats, bots, open, responsible, members] = await Promise.all([
    db.supportTicket.groupBy({ by: ["websiteId"], where: { workspaceId, websiteId: { in: ids } }, _count: { _all: true } }),
    db.supportBot.findMany({ where: { websiteId: { in: ids }, enabled: true }, select: { websiteId: true } }),
    db.supportTicket.groupBy({
      by: ["websiteId"],
      where: { workspaceId, websiteId: { in: ids }, status: { not: "SOLVED" }, isSpam: false },
      _count: { _all: true },
    }),
    db.supportWebsiteMember.findMany({ where: { workspaceId }, select: { websiteId: true, userId: true } }),
    db.membership.findMany({
      where: supportPeople(workspaceId),
      orderBy: { createdAt: "asc" },
      select: { userId: true, kind: true, supportLevel: true, user: { select: { name: true, email: true } } },
    }),
  ]);
  const nameOf = new Map(members.map((member) => [member.userId, member.user.name || member.user.email]));
  const used = new Set(chats.map((row) => row.websiteId));
  const on = new Set(bots.map((row) => row.websiteId));
  const openOf = new Map(open.map((row) => [row.websiteId, row._count._all]));
  const rows: WebsiteOverview[] = websites.map((website) => ({
    ...website,
    widgetUsed: used.has(website.id),
    botOn: on.has(website.id),
    open: openOf.get(website.id) ?? 0,
    responsible: responsible
      .filter((row) => row.websiteId === website.id && nameOf.has(row.userId))
      .map((row) => ({ id: row.userId, name: nameOf.get(row.userId)! })),
  }));
  const people: WebsiteMember[] = members.map((member) => ({
    id: member.userId,
    name: nameOf.get(member.userId)!,
    isAdmin: member.kind === "ADMIN",
    level: member.supportLevel,
  }));
  return { websites: rows, members: people };
}

export const identityNameSchema = z
  .string()
  .trim()
  .min(1, "Give the website a name.")
  .max(80, "A name has at most 80 characters.");

export type IdentityResult =
  { ok: true; name: string; slug: string } | { ok: false; status: number; field: "name" | "slug" | null; error: string };

/** Renames a website and/or changes its slug. Every check runs before anything is written, so a refusal leaves both as they were. */
export async function updateWebsiteIdentity(
  workspaceId: string,
  websiteId: number,
  input: { name?: string; slug?: string },
): Promise<IdentityResult> {
  const db = workspaceDb(workspaceId);
  const website = await db.website.findFirst({
    where: { id: websiteId, workspaceId },
    select: { id: true, name: true, slug: true },
  });
  if (!website) return { ok: false, status: 404, field: null, error: "Website not found." };
  let name = website.name;
  if (input.name !== undefined) {
    const parsed = identityNameSchema.safeParse(input.name);
    if (!parsed.success)
      return { ok: false, status: 400, field: "name", error: parsed.error.issues[0]?.message ?? "Give the website a name." };
    name = parsed.data;
    try {
      await assertNameFree(workspaceId, name, websiteId);
    } catch (error) {
      if (error instanceof WebsiteError) return { ok: false, status: 409, field: "name", error: error.message };
      throw error;
    }
  }
  let slug = website.slug;
  if (input.slug !== undefined) {
    const checked = validateSlug(input.slug);
    if (!checked.ok) return { ok: false, status: 400, field: "slug", error: checked.error };
    const change = await changeWebsiteSlug(workspaceId, websiteId, checked.slug);
    if (!change.ok) return { ok: false, status: change.status, field: "slug", error: change.error };
    slug = change.slug;
  }
  if (name !== website.name) await db.website.update({ where: { id: websiteId }, data: { name } });
  return { ok: true, name, slug };
}
