/** Managing where Support events go: the webhooks and Slack connections of one workspace. */
import { z } from "zod";
import { generateWebhookSecret } from "@/lib/webhooks/signing";
import { workspaceDb } from "@/lib/db";
import { assertSafeOutboundUrl, isSlackWebhookUrl, OutboundUrlError, type LookupFn } from "@/lib/security/outbound-url";
import { encrypt } from "@/lib/security/encrypt";
import {
  MAX_ENDPOINTS,
  RECORD_EVENTS,
  SLACK_EVENTS,
  WEBHOOK_EVENTS,
  forgetEndpoints,
  isEventFor,
  type EndpointKind,
} from "@/lib/support/events";

export class EndpointError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
    /** The form field the message belongs beside. */
    readonly field?: "name" | "url" | "events" | "websiteId",
  ) {
    super(message);
    this.name = "EndpointError";
  }
}

const name = z.string().trim().min(1, "Give it a name.").max(60, "A name is 60 characters at most.");
const url = z.string().trim().min(1, "Paste the URL.").max(2000);
const events = z.array(z.string()).min(1, "Choose at least one event.").max(60);

export const createEndpointSchema = z.object({
  kind: z.enum(["webhook", "slack"]),
  name,
  url,
  events,
  /** One website, or null for every website. */
  websiteId: z.number().int().positive().nullable().default(null),
  includePreview: z.boolean().default(true),
});
export const updateEndpointSchema = z.object({
  name: name.optional(),
  url: url.optional(),
  events: events.optional(),
  websiteId: z.number().int().positive().nullable().optional(),
  includePreview: z.boolean().optional(),
  active: z.boolean().optional(),
});

export type EndpointView = {
  id: string;
  kind: EndpointKind;
  name: string;
  /** Host only; the full address never leaves the server. */
  urlHint: string;
  websiteId: number | null;
  events: string[];
  includePreview: boolean;
  active: boolean;
  pausedReason: string | null;
  createdAt: string;
};

const VIEW = {
  id: true,
  kind: true,
  name: true,
  urlHint: true,
  websiteId: true,
  events: true,
  includePreview: true,
  active: true,
  pausedReason: true,
  createdAt: true,
} as const;
type ViewRow = {
  id: string;
  kind: string;
  name: string;
  urlHint: string;
  websiteId: number | null;
  events: string[];
  includePreview: boolean;
  active: boolean;
  pausedReason: string | null;
  createdAt: Date;
};
const toView = (row: ViewRow): EndpointView => ({
  ...row,
  kind: row.kind as EndpointKind,
  createdAt: row.createdAt.toISOString(),
});

export const SLACK_URL_HELP = "A Slack webhook URL starts with https://hooks.slack.com/services/.";

/** The address as stored and as shown. Throws `EndpointError` for anything that is not a safe public HTTPS address. */
async function checkedUrl(kind: EndpointKind, raw: string, lookup?: LookupFn) {
  if (kind === "slack" && !isSlackWebhookUrl(raw)) throw new EndpointError(SLACK_URL_HELP, 400, "url");
  try {
    const { url: parsed } = await assertSafeOutboundUrl(raw, { lookup });
    return { urlEncrypted: encrypt(parsed.toString(), "support-event"), urlHint: parsed.hostname };
  } catch (error) {
    if (error instanceof OutboundUrlError) throw new EndpointError(error.message, 400, "url");
    throw error;
  }
}

function checkedEvents(kind: EndpointKind, list: string[]) {
  const unknown = list.find((type) => !isEventFor(kind, type));
  if (unknown)
    throw new EndpointError(
      `"${unknown}" is not an event a ${kind === "slack" ? "Slack connection" : "webhook"} can receive.`,
      400,
      "events",
    );
  const order: string[] =
    kind === "slack" ? SLACK_EVENTS.map((event) => event.type) : [...WEBHOOK_EVENTS.map((event) => event.type), ...RECORD_EVENTS];
  return [...new Set(list)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

async function checkedWebsite(workspaceId: string, websiteId: number | null) {
  const db = workspaceDb(workspaceId);
  if (websiteId === null) return null;
  const website = await db.website.findFirst({ where: { id: websiteId, workspaceId }, select: { id: true } });
  if (!website) throw new EndpointError("That website is not in this workspace.", 400, "websiteId");
  return website.id;
}

export async function listEndpoints(workspaceId: string): Promise<EndpointView[]> {
  const db = workspaceDb(workspaceId);
  return (await db.supportEventEndpoint.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" }, select: VIEW })).map(
    toView,
  );
}

/** Creates an endpoint. A webhook's signing secret is returned here and never again. */
export async function createEndpoint(
  workspaceId: string,
  input: z.output<typeof createEndpointSchema>,
  lookup?: LookupFn,
  /** Who adds it, for the Integrations page. */
  createdById?: string,
): Promise<{ endpoint: EndpointView; secret: string | null }> {
  const db = workspaceDb(workspaceId);
  if ((await db.supportEventEndpoint.count({ where: { workspaceId } })) >= MAX_ENDPOINTS)
    throw new EndpointError(
      `A workspace can have ${MAX_ENDPOINTS} webhooks and Slack connections. Delete one to add another.`,
      409,
    );
  const [address, websiteId] = await Promise.all([
    checkedUrl(input.kind, input.url, lookup),
    checkedWebsite(workspaceId, input.websiteId),
  ]);
  const secret = input.kind === "webhook" ? generateWebhookSecret() : null;
  const row = await db.supportEventEndpoint.create({
    data: {
      workspaceId,
      kind: input.kind,
      name: input.name,
      ...address,
      websiteId,
      events: checkedEvents(input.kind, input.events),
      includePreview: input.includePreview,
      secretEncrypted: secret ? encrypt(secret, "support-event") : null,
      createdById: createdById ?? null,
    },
    select: VIEW,
  });
  forgetEndpoints(workspaceId);
  return { endpoint: toView(row), secret };
}

export async function getEndpoint(workspaceId: string, id: string) {
  const db = workspaceDb(workspaceId);
  const row = await db.supportEventEndpoint.findFirst({ where: { id, workspaceId } });
  if (!row) throw new EndpointError("That connection no longer exists.", 404);
  return row;
}

/** Turning an endpoint back on clears its failure count, so one more failure does not pause it again at once. */
export async function updateEndpoint(
  workspaceId: string,
  id: string,
  input: z.output<typeof updateEndpointSchema>,
  lookup?: LookupFn,
): Promise<EndpointView> {
  const db = workspaceDb(workspaceId);
  const current = await getEndpoint(workspaceId, id);
  const kind = current.kind as EndpointKind;
  const row = await db.supportEventEndpoint.update({
    where: { id: current.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.url !== undefined ? await checkedUrl(kind, input.url, lookup) : {}),
      ...(input.events !== undefined ? { events: checkedEvents(kind, input.events) } : {}),
      ...(input.websiteId !== undefined ? { websiteId: await checkedWebsite(workspaceId, input.websiteId) } : {}),
      ...(input.includePreview !== undefined ? { includePreview: input.includePreview } : {}),
      ...(input.active !== undefined
        ? { active: input.active, ...(input.active ? { consecutiveFailures: 0, pausedReason: null } : {}) }
        : {}),
    },
    select: VIEW,
  });
  forgetEndpoints(workspaceId);
  return toView(row);
}

export async function deleteEndpoint(workspaceId: string, id: string) {
  const db = workspaceDb(workspaceId);
  const current = await getEndpoint(workspaceId, id);
  await db.supportEventEndpoint.delete({ where: { id: current.id } });
  forgetEndpoints(workspaceId);
}

/** A new signing secret, shown once. Deliveries already queued are signed with it when they are sent. */
export async function rotateSecret(workspaceId: string, id: string) {
  const db = workspaceDb(workspaceId);
  const current = await getEndpoint(workspaceId, id);
  if (current.kind !== "webhook") throw new EndpointError("A Slack connection has no signing secret.");
  const secret = generateWebhookSecret();
  await db.supportEventEndpoint.update({
    where: { id: current.id },
    data: { secretEncrypted: encrypt(secret, "support-event") },
  });
  return secret;
}

export type DeliveryView = {
  id: string;
  /** The same on every try, so a receiver can ignore a repeat. */
  eventId: string;
  eventType: string;
  isTest: boolean;
  status: string;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  /** When the next try is due, while one is waiting. */
  nextTryAt: string | null;
  createdAt: string;
};

export async function recentDeliveries(workspaceId: string, id: string, take = 20): Promise<DeliveryView[]> {
  const db = workspaceDb(workspaceId);
  const current = await getEndpoint(workspaceId, id);
  const rows = await db.supportEventDelivery.findMany({
    where: { endpointId: current.id },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true,
      eventId: true,
      eventType: true,
      isTest: true,
      status: true,
      attempts: true,
      lastStatusCode: true,
      lastError: true,
      nextTryAt: true,
      createdAt: true,
    },
  });
  return rows.map((row) => ({ ...row, nextTryAt: row.nextTryAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString() }));
}
