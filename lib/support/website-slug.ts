import { Prisma } from "@prisma/client";
import { workspaceDb, workspaceTx } from "@/lib/db";

/** A website's slug can change any number of times. Every old slug stays an alias, so help links that carry it keep working. */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/;
export const SLUG_RULES = "Use 2 to 40 lowercase letters, digits or hyphens, starting and ending with a letter or digit.";

export function validateSlug(value: string): { ok: true; slug: string } | { ok: false; error: string } {
  const slug = value.trim().toLowerCase();
  return SLUG_RE.test(slug) && !slug.includes("--") ? { ok: true, slug } : { ok: false, error: SLUG_RULES };
}

/** Slugs in use in the workspace, current and old, so a new website does not take one. */
export async function takenSlugs(workspaceId: string, startsWith = ""): Promise<Set<string>> {
  const db = workspaceDb(workspaceId);
  const [websites, aliases] = await Promise.all([
    db.website.findMany({ where: { workspaceId, slug: { startsWith } }, select: { slug: true } }),
    db.websiteSlugAlias.findMany({ where: { workspaceId, slug: { startsWith } }, select: { slug: true } }),
  ]);
  return new Set([...websites, ...aliases].map((row) => row.slug));
}

export type SlugChange =
  { ok: true; slug: string; previous: string; changed: boolean } | { ok: false; status: number; error: string };

/** Changes a website's slug in one transaction and keeps the old one as an alias. */
export async function changeWebsiteSlug(workspaceId: string, websiteId: number, next: string): Promise<SlugChange> {
  const valid = validateSlug(next);
  if (!valid.ok) return { ok: false, status: 400, error: valid.error };
  const slug = valid.slug;
  try {
    return await workspaceTx(workspaceId, async (tx): Promise<SlugChange> => {
      const website = await tx.website.findFirst({ where: { id: websiteId, workspaceId }, select: { slug: true } });
      if (!website) return { ok: false, status: 404, error: "Website not found." };
      const previous = website.slug;
      if (previous === slug) return { ok: true, slug, previous, changed: false };
      const other = await tx.website.findFirst({ where: { workspaceId, slug, id: { not: websiteId } }, select: { name: true } });
      if (other) return { ok: false, status: 409, error: `${other.name} already uses ${slug}.` };
      const key = { workspaceId_slug: { workspaceId, slug } };
      const alias = await tx.websiteSlugAlias.findUnique({
        where: key,
        select: { websiteId: true, website: { select: { name: true } } },
      });
      if (alias && alias.websiteId !== websiteId) {
        return { ok: false, status: 409, error: `${slug} was used by ${alias.website.name} before and still leads there.` };
      }
      if (alias) await tx.websiteSlugAlias.delete({ where: key });
      await tx.websiteSlugAlias.create({ data: { workspaceId, websiteId, slug: previous } });
      await tx.website.update({ where: { id: websiteId }, data: { slug } });
      return { ok: true, slug, previous, changed: true };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { ok: false, status: 409, error: `${slug} is already in use. Try another.` };
    }
    throw error;
  }
}
