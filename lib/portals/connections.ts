import type { ListingPortal } from "@prisma/client";
import type { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import type { OutHome } from "@/lib/listings/outgoing-write";
import { adapterOf, KNOWN_PORTALS, portalAdapters } from "@/lib/portals/adapters";
import { portalsLater } from "@/lib/portals/queue";
import type { PortalProblem, PortalRow, PortalsView, portalAct, portalChange, portalInput } from "@/lib/portals/shape";
import { differenceOf, lockDetails, openDetails, stateOf, wantedHomes } from "@/lib/portals/state";
import { holdPortal, type Deps } from "@/lib/portals/sync";
import { PortalError, type Details, type PortalAdapter } from "@/lib/portals/types";
import { outsideFetch } from "@/lib/security/outside";
import { appAddress } from "@/lib/settings/address";

type Who = Pick<CrmContext, "workspaceId" | "access" | "actor">;
const MOST_PROBLEMS = 100;

export async function listPortals(by: Who): Promise<PortalsView> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const { country } = await db.workspace.findUniqueOrThrow({ where: { id: by.workspaceId }, select: { country: true } });
  const here = (countries: string[]) => countries.includes(country);
  const offered = portalAdapters()
    .filter((one) => one.accepted)
    .sort((a, b) => Number(here(b.countries)) - Number(here(a.countries)) || a.name.localeCompare(b.name));
  const connections = await db.listingPortal.findMany({
    include: { team: { select: { id: true, name: true } }, listings: true },
    orderBy: { createdAt: "asc" },
  });
  return {
    country,
    offered: offered.map(({ key, name, countries, details }) => ({
      ...{ key, name, own: here(countries) },
      details: details.map((detail) => ({ ...detail, secret: Boolean(detail.secret) })),
    })),
    known: KNOWN_PORTALS.filter((one) => here(one.countries) && !offered.some((other) => other.name === one.name)).map(
      ({ name, way }) => ({ name, way }),
    ),
    connections: (
      await Promise.all(
        connections.map(async ({ team, listings, ...portal }): Promise<PortalRow | null> => {
          const adapter = adapterOf(portal.adapter);
          if (!adapter) return null;
          const homes = portal.ending
            ? []
            : await workspaceTx(by.workspaceId, (tx) => wantedHomes(tx, portal), { timeout: 60_000 });
          const rows = new Map(listings.map((row) => [row.ref, row]));
          const states = homes.map((home) => ({ home, row: rows.get(home.key) ?? null }));
          const judged = states.map(({ home, row }) => ({ home, row, ...stateOf(adapter, country, home, row) }));
          const names = new Map(
            (
              await db.property.findMany({
                where: {
                  id: { in: [...judged.map(({ home }) => home.key), ...listings.flatMap((row) => row.propertyId ?? [])] },
                },
                select: { id: true, name: true },
              })
            ).map((one) => [one.id, one.name]),
          );
          const here = new Set(homes.map((home) => home.key));
          const problems: PortalProblem[] = [
            ...judged
              .filter(({ state, row }) => state === "incomplete" || state === "refused" || (row?.difference && state !== "off"))
              .map(({ home, row, state, missing }) => ({
                ...{ propertyId: home.key, name: names.get(home.key) ?? "", state, missing },
                ...{ message: row?.message ?? null, difference: differenceOf(row) },
              })),
            // Homes that should not be there any more.
            ...listings
              .filter((row) => !here.has(row.ref) && row.propertyId && (row.difference || row.refused === "withdraw"))
              .map((row) => ({
                ...{ propertyId: row.propertyId!, name: names.get(row.propertyId!) ?? "", missing: [] },
                ...{ state: row.there ? ("removing" as const) : ("not_there" as const) },
                ...{ message: row.message, difference: differenceOf(row) },
              })),
          ];
          const open = openDetails(portal);
          return {
            ...{ id: portal.id, adapter: adapter.key, name: adapter.name, team },
            details: Object.fromEntries(adapter.details.filter((one) => !one.secret).map(({ name }) => [name, open[name] ?? ""])),
            ...{ sourced: portal.sourced, testedAt: portal.testedAt?.toISOString() ?? null, paused: portal.paused },
            ...{ ending: portal.ending, error: portal.error as PortalRow["error"], others: portal.others },
            failingSince: portal.failingSince?.toISOString() ?? null,
            comparedAt: portal.comparedAt?.toISOString() ?? null,
            live: judged.filter(({ state }) => state === "live").length,
            waiting:
              judged.filter(({ state }) => state === "waiting").length +
              listings.filter((row) => row.there && !here.has(row.ref)).length,
            problems: problems.slice(0, MOST_PROBLEMS),
          };
        }),
      )
    ).filter((row) => row !== null),
  };
}

const noted = (db: Tx, by: Who, action: "created" | "updated", portal: { id: string }, name: string, change = {}) =>
  recordChange(db, by.workspaceId, by.actor, action, { type: "listing_portal", id: portal.id, label: name }, change);

/** Keeps a secret that was left empty, because it is never shown again. */
function detailsFrom(adapter: PortalAdapter, given: Details, before: Details = {}): Details {
  const details: Details = {};
  for (const { name, label, secret } of adapter.details) {
    const value = given[name] || (secret ? before[name] : "");
    if (!value) throw invalid(`${label} is missing.`, { [`details.${name}`]: "Enter what the portal gave you." });
    if (name === "address" && !/^https?:\/\/[^\s]+$/i.test(value))
      throw invalid("This is not a web address.", { "details.address": "Enter an address that starts with https://." });
    details[name] = value;
  }
  // A key that was typed in for one address is not sent to another one.
  const moved = adapter.details.some(({ name, secret }) => !secret && before[name] && before[name] !== details[name]);
  const kept = adapter.details.filter(({ name, secret }) => secret && !given[name]);
  if (moved && kept.length)
    throw invalid("Enter the secret again.", {
      [`details.${kept[0].name}`]: "The other details changed, so enter this again.",
    });
  return details;
}

export async function addPortal(by: Who, input: z.infer<typeof portalInput>): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  const adapter = adapterOf(input.adapter);
  if (!adapter?.accepted) throw notFound("This portal");
  const details = lockDetails(detailsFrom(adapter, input.details));
  return workspaceTx(by.workspaceId, async (db) => {
    const { adapter: key, teamId, sourced } = input;
    if (!(await db.team.findUnique({ where: { id: teamId } }))) throw notFound("This team");
    if (await db.listingPortal.count({ where: { teamId, adapter: key } }))
      throw conflict("connected_already", "This team is connected to this portal already.");
    const portal = await db.listingPortal.create({
      data: { workspaceId: by.workspaceId, teamId, adapter: key, details, sourced },
    });
    await noted(db, by, "created", portal, adapter.name);
    return { id: portal.id };
  });
}

async function portalFor(db: Tx, id: string): Promise<{ portal: ListingPortal; adapter: PortalAdapter }> {
  const portal = await db.listingPortal.findUnique({ where: { id } });
  const adapter = portal && adapterOf(portal.adapter);
  if (!portal || !adapter) throw notFound("This connection");
  return { portal, adapter };
}

export async function changePortal(by: Who, id: string, input: z.infer<typeof portalChange>): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const { portal, adapter } = await portalFor(db, id);
    const before = openDetails(portal);
    const details = detailsFrom(adapter, input.details, before);
    const changed = JSON.stringify(before) !== JSON.stringify(details);
    await db.listingPortal.update({
      where: { id },
      data: {
        sourced: input.sourced,
        ...(changed && {
          ...{ details: lockDetails(details), testedAt: null, error: null, failingSince: null, waitUntil: null, tries: 0 },
        }),
      },
    });
    await noted(db, by, "updated", portal, adapter.name, {
      ...(changed && { details: { from: null, to: "Changed" } }),
      ...(portal.sourced !== input.sourced && { sourced: { from: portal.sourced, to: input.sourced } }),
    });
  });
  await portalsLater(by.workspaceId);
}

/** Made up on purpose, so a test never shows a real home. */
const sample = (workspace: { name: string; currency: string; areaUnit: string }): OutHome => ({
  ...{ key: "test", number: "TEST", status: "ACTIVE", purpose: "SALE", type: "apartment", price: "100000" },
  ...{ currency: workspace.currency, street: "1 Test Street", area: "Test area", city: "Test town", postalCode: "00000" },
  ...{ latitude: 0, longitude: 0, bedrooms: 2, bathrooms: 1, interiorSize: 80, lotSize: null, areaUnit: workspace.areaUnit },
  ...{ floor: 1, yearBuilt: 2000, energyRating: "C", features: ["Test"], floorPlans: [] },
  description: "This is a test listing. It is not a home that is for sale.",
  ...{ photos: [appAddress("/test-listing.png")], page: appAddress("/"), agentName: "Test", agentPhone: "+10000000000" },
  ...{ agencyName: workspace.name, publishedAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() },
});

async function testPortal(by: Who, id: string, deps: Deps): Promise<void> {
  const db = workspaceDb(by.workspaceId) as unknown as Tx;
  const { portal, adapter } = await portalFor(db, id);
  const workspace = await db.workspace.findUniqueOrThrow({
    where: { id: by.workspaceId },
    select: { name: true, currency: true, areaUnit: true },
  });
  const client = adapter.connect(openDetails(portal), deps.fetch ?? (outsideFetch as typeof fetch));
  const free = await holdPortal(portal, async () => {
    try {
      const ref = `test-${portal.id}`;
      await client.send(ref, adapter.write(sample(workspace)));
      await client.withdraw(ref);
    } catch (error) {
      if (!(error instanceof PortalError)) throw error;
      const said = error.message !== error.kind && error.message ? ` It said: ${error.message}` : "";
      const words = {
        sign_in: "The portal does not accept these details. Check them with the portal.",
        down: "The portal does not answer at the moment. Try again later.",
        refused: `The portal refused the test listing.${said}`,
      };
      throw conflict(`portal_${error.kind}`, words[error.kind]);
    }
    await db.listingPortal.update({
      where: { id },
      data: { testedAt: deps.now ?? new Date(), error: null, failingSince: null, waitUntil: null, tries: 0 },
    });
    await noted(db, by, "updated", portal, adapter.name, { testListing: { from: null, to: "Accepted" } });
  });
  if (!free) throw conflict("portal_busy", "Homes are being sent to this portal right now. Try again in a minute.");
}

export async function actOnPortal(by: Who, id: string, { action }: z.infer<typeof portalAct>, deps: Deps = {}): Promise<void> {
  requireSettings(by, "workspace");
  if (action === "test") await testPortal(by, id, deps);
  else
    await workspaceTx(by.workspaceId, async (db) => {
      const { portal, adapter } = await portalFor(db, id);
      if (portal.ending) throw conflict("portal_ending", "This connection is ending already.");
      const change = action === "end" ? { ending: true, waitUntil: null } : { paused: action === "pause" };
      await db.listingPortal.update({ where: { id }, data: change });
      await noted(
        db,
        by,
        "updated",
        portal,
        adapter.name,
        action === "end" ? { ending: { from: false, to: true } } : { paused: { from: portal.paused, to: action === "pause" } },
      );
    });
  await portalsLater(by.workspaceId);
}

/** Without taking anything off the portal, for when the portal does not let the agency in any more. */
export async function forgetPortal(by: Who, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const { portal, adapter } = await portalFor(db, id);
    await db.listingPortal.delete({ where: { id } });
    await recordChange(
      db,
      by.workspaceId,
      by.actor,
      "deleted",
      { type: "listing_portal", id: portal.id, label: adapter.name },
      {},
    );
  });
}
