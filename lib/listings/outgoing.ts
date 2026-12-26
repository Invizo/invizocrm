import type { OutgoingFeed, Prisma } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { photoUrls } from "@/lib/files/upload";
import { recordChange } from "@/lib/history/record";
import { notFound } from "@/lib/http/errors";
import { chosenInput, layoutInput, type Chosen, type OutLayout, type outgoingInput } from "@/lib/listings/outgoing-shape";
import { writeFeed, type OutHome } from "@/lib/listings/outgoing-write";
import { publicFacts } from "@/lib/properties/public";
import { decrypt, encrypt } from "@/lib/security/encrypt";
import { appAddress } from "@/lib/settings/address";

type Who = Pick<CrmContext, "workspaceId" | "access" | "actor">;
export type OutgoingRow = {
  id: string;
  name: string;
  address: string;
  layout: OutLayout;
  chosen: Chosen;
  paused: boolean;
  homes: number;
  collectedAt: string | null;
  collected: number | null;
};

const MOST_HOMES = 20_000;
const PER_READ = 500;
const PURPOSE = "outgoing-feed";
const hashOf = (token: string) => createHash("sha256").update(token).digest("base64url");
const newToken = () => {
  const token = randomBytes(32).toString("base64url");
  return { tokenHash: hashOf(token), token: encrypt(token, PURPOSE) };
};
const ENDING = { reso: "json", json: "json", xml: "xml", csv: "csv" } as const;

/** Only homes with a public page, so nothing leaves here that the agency did not publish itself. */
const homesOf = (chosen: Chosen): Prisma.PropertyWhereInput => ({
  publishedAt: { not: null },
  publicSlug: { not: null },
  status: { in: chosen.statuses },
  purpose: { in: chosen.purposes },
  ...(chosen.teamIds.length && { teamIds: { hasSome: chosen.teamIds } }),
  ...(!chosen.sourced && { listing: { is: null } }),
});

export async function listOutgoing(by: Who): Promise<OutgoingRow[]> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const feeds = await db.outgoingFeed.findMany({ orderBy: { createdAt: "asc" } });
  return Promise.all(
    feeds.map(async (feed) => {
      const [layout, chosen] = [layoutInput.parse(feed.layout), chosenInput.parse(feed.chosen)];
      return {
        ...{ id: feed.id, name: feed.name, layout, chosen, paused: feed.paused, collected: feed.collected },
        address: appAddress(`/api/feeds/${decrypt(feed.token, PURPOSE)}.${ENDING[layout.format]}`),
        homes: await db.property.count({ where: homesOf(chosen) }),
        collectedAt: feed.collectedAt?.toISOString() ?? null,
      };
    }),
  );
}

const noted = (
  db: Tx,
  by: Who,
  action: "created" | "updated" | "deleted",
  feed: Pick<OutgoingFeed, "id" | "name">,
  change = {},
) => recordChange(db, by.workspaceId, by.actor, action, { type: "outgoing_feed", id: feed.id, label: feed.name }, change);

export async function saveOutgoing(by: Who, id: string | null, input: z.infer<typeof outgoingInput>): Promise<void> {
  requireSettings(by, "workspace");
  const data = { name: input.name, layout: input.layout, chosen: input.chosen };
  await workspaceTx(by.workspaceId, async (db) => {
    const teams = [...new Set(input.chosen.teamIds)];
    if ((await db.team.count({ where: { id: { in: teams } } })) !== teams.length) throw notFound("One of these teams");
    if (!id) {
      const feed = await db.outgoingFeed.create({ data: { workspaceId: by.workspaceId, ...newToken(), ...data } });
      return noted(db, by, "created", feed);
    }
    const before = await db.outgoingFeed.findUnique({ where: { id } });
    if (!before) throw notFound("This feed");
    await noted(db, by, "updated", await db.outgoingFeed.update({ where: { id }, data }), {
      ...(before.name !== data.name && { name: { from: before.name, to: data.name } }),
      ...(JSON.stringify(chosenInput.parse(before.chosen)) !== JSON.stringify(data.chosen) && {
        homesInFeed: { from: null, to: "Changed" },
      }),
    });
  });
}

export const outgoingAct = z.object({ action: z.enum(["pause", "resume", "new_address"]) });

export async function actOnOutgoing(by: Who, id: string, { action }: z.infer<typeof outgoingAct>): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    if (!(await db.outgoingFeed.findUnique({ where: { id } }))) throw notFound("This feed");
    const data = action === "new_address" ? newToken() : { paused: action === "pause" };
    const feed = await db.outgoingFeed.update({ where: { id }, data });
    await noted(db, by, "updated", feed, {
      ...(action === "new_address"
        ? { address: { from: null, to: "Replaced" } }
        : { paused: { from: !feed.paused, to: feed.paused } }),
    });
  });
}

export async function endOutgoing(by: Who, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const feed = await db.outgoingFeed.findUnique({ where: { id } });
    if (!feed) throw notFound("This feed");
    await db.outgoingFeed.delete({ where: { id } });
    await noted(db, by, "deleted", feed);
  });
}

/** What may leave about these homes. Every way out reads this: a feed that is collected and a portal that is sent to. */
export async function readHomes(db: Tx, where: Prisma.PropertyWhereInput): Promise<OutHome[]> {
  const { name: agencyName, areaUnit } = await db.workspace.findFirstOrThrow({ select: { name: true, areaUnit: true } });
  const members = await db.membership.findMany({
    where: { deactivatedAt: null },
    select: { userId: true, phone: true, user: { select: { name: true } } },
  });
  const agents = new Map(members.map((member) => [member.userId, member]));
  const homes: OutHome[] = [];
  for (let after: string | undefined; homes.length < MOST_HOMES;) {
    const rows = await db.property.findMany({
      where,
      include: {
        photos: {
          where: { file: { status: "READY" } },
          include: { file: { select: { status: true, visibility: true, sizes: true } } },
          orderBy: { position: "asc" },
        },
      },
      orderBy: { id: "asc" },
      ...{ take: PER_READ, ...(after && { skip: 1, cursor: { id: after } }) },
    });
    for (const { photos, ...row } of rows) {
      const facts = publicFacts(row);
      const agent = row.assignedToId ? agents.get(row.assignedToId) : undefined;
      const urls = (plans: boolean) =>
        photos
          .filter((photo) => photo.floorPlan === plans)
          .flatMap(({ file }) => {
            const sizes = Object.values(photoUrls(file) ?? {});
            return sizes.length ? [sizes.reduce((best, size) => (size.width > best.width ? size : best)).url] : [];
          })
          .map((url) => new URL(url, appAddress("/")).toString());
      homes.push({
        ...{ key: row.id, number: facts.listingNumber, status: facts.status, purpose: facts.purpose, type: facts.type },
        ...{ price: facts.price, currency: facts.currency, street: facts.street, area: facts.area, city: facts.city },
        ...{
          postalCode: facts.postalCode,
          latitude: facts.position?.latitude ?? null,
          longitude: facts.position?.longitude ?? null,
        },
        ...{ bedrooms: facts.bedrooms, bathrooms: facts.bathrooms, interiorSize: facts.interiorSize, lotSize: facts.lotSize },
        ...{ areaUnit, floor: facts.floor, yearBuilt: facts.yearBuilt, energyRating: facts.energyRating },
        ...{ features: facts.features, description: facts.description, photos: urls(false), floorPlans: urls(true) },
        page: appAddress(`/homes/${row.publicSlug}`),
        ...{ agentName: agent?.user.name ?? null, agentPhone: agent?.phone ?? null, agencyName },
        ...{ publishedAt: row.publishedAt!.toISOString(), updatedAt: row.updatedAt.toISOString() },
      });
    }
    if (rows.length < PER_READ) break;
    after = rows.at(-1)!.id;
  }
  return homes;
}

/** What a collector gets. Null for an address that was never given out, was replaced, or whose feed is paused. */
export async function collectFeed(token: string): Promise<{ type: string; body: string } | null> {
  if (!/^[\w-]{43}$/.test(token)) return null;
  const feed = await systemDb().outgoingFeed.findUnique({ where: { tokenHash: hashOf(token) } });
  if (!feed || feed.paused) return null;
  return workspaceTx(
    feed.workspaceId,
    async (db) => {
      const homes = await readHomes(db, homesOf(chosenInput.parse(feed.chosen)));
      await db.outgoingFeed.updateMany({ where: { id: feed.id }, data: { collectedAt: new Date(), collected: homes.length } });
      return writeFeed(layoutInput.parse(feed.layout), homes);
    },
    { timeout: 60_000 },
  );
}
