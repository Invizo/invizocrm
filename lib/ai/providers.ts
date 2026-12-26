import { z } from "zod";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { invalid, notFound } from "@/lib/http/errors";
import { encrypt, readSecret, secretHint } from "@/lib/security/encrypt";
import { settings } from "@/lib/settings/env";
import type { ChatJsonFormat } from "@/lib/ai/chat-json";
import { PRESETS, PROVIDER_KINDS, type ProviderKind } from "@/lib/ai/presets";

/**
 * The AI providers a workspace has set up, tried in its order. Answers of the chatbot, writing help and translation
 * all use this one list, and nothing is sent to any of them before an admin agreed to it (`Workspace.aiConsentAt`).
 */

const KEY_PURPOSE = "ai-provider";

/** Everything a call needs, with the key readable. Never leaves the server. */
export type Provider = {
  id: string;
  kind: ProviderKind;
  name: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
  formats?: ChatJsonFormat[];
  extraBody?: Record<string, unknown>;
};

type Stored = { id: string; kind: string; name: string; baseUrl: string | null; model: string; keyEncrypted: string };

export function toProvider(row: Stored): Provider | null {
  const apiKey = readSecret(row.keyEncrypted, KEY_PURPOSE);
  const kind = PROVIDER_KINDS.find((known) => known === row.kind);
  if (!apiKey || !kind) return null;
  const preset = PRESETS[kind];
  const baseUrl = kind === "other" ? row.baseUrl : preset.baseUrl;
  // Without its address the key of another provider would be sent to OpenAI.
  if (!baseUrl && kind !== "openai") return null;
  return {
    id: row.id,
    kind,
    name: row.name,
    apiKey,
    model: row.model,
    ...(baseUrl ? { baseUrl } : {}),
    ...(preset.formats ? { formats: preset.formats } : {}),
    ...(preset.extraBody ? { extraBody: preset.extraBody } : {}),
  };
}

/** The workspace's providers in the order they are tried, or none while no admin has agreed to sending text to them. */
export async function readyProviders(workspaceId: string): Promise<Provider[]> {
  const db = workspaceDb(workspaceId);
  const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { aiConsentAt: true } });
  if (!workspace?.aiConsentAt) return [];
  const rows = await db.aiProvider.findMany({ where: { workspaceId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  return rows.map(toProvider).filter((provider): provider is Provider => provider !== null);
}

export type ProviderView = {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  model: string;
  keyHint: string;
};

export async function listProviders(workspaceId: string): Promise<ProviderView[]> {
  const rows = await workspaceDb(workspaceId).aiProvider.findMany({
    where: { workspaceId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { id: true, kind: true, name: true, baseUrl: true, model: true, keyHint: true },
  });
  return rows.map((row) => ({ ...row, kind: row.kind as ProviderKind }));
}

/** Plain http is only for a model on the own network, which an installation open to everyone never reaches. */
function checkedAddress(value: string | null | undefined): string {
  let url: URL;
  try {
    url = new URL(value ?? "");
  } catch {
    throw invalid("Check the address.", { baseUrl: "Enter the full address, for example https://models.example.com/v1" });
  }
  const allowed = url.protocol === "https:" || (url.protocol === "http:" && !settings().PUBLIC_SIGN_UP);
  if (!allowed) throw invalid("Check the address.", { baseUrl: "The address must start with https://" });
  return url.toString().replace(/\/+$/, "");
}

const text = (max: number) => z.string().trim().min(1, "Fill this in.").max(max);

export const providerInput = z.object({
  kind: z.enum(PROVIDER_KINDS),
  name: text(60).optional(),
  baseUrl: z.string().trim().max(300).nullish(),
  model: text(120),
  /** Left out on a change: the stored key stays. */
  apiKey: text(500).optional(),
});
export type ProviderInput = z.infer<typeof providerInput>;

const fields = (input: ProviderInput) => ({
  kind: input.kind,
  name: input.name || PRESETS[input.kind].name,
  baseUrl: input.kind === "other" ? checkedAddress(input.baseUrl) : null,
  model: input.model,
});

const storedKey = (apiKey: string) => ({ keyEncrypted: encrypt(apiKey, KEY_PURPOSE), keyHint: secretHint(apiKey) });

export async function addProvider(workspaceId: string, input: ProviderInput): Promise<string> {
  if (!input.apiKey) throw invalid("Enter the key.", { apiKey: "Enter the key of this provider." });
  const db = workspaceDb(workspaceId);
  const last = await db.aiProvider.aggregate({ where: { workspaceId }, _max: { position: true } });
  const row = await db.aiProvider.create({
    data: { workspaceId, ...fields(input), ...storedKey(input.apiKey), position: (last._max.position ?? -1) + 1 },
    select: { id: true },
  });
  return row.id;
}

export async function changeProvider(workspaceId: string, id: string, input: ProviderInput): Promise<void> {
  const db = workspaceDb(workspaceId);
  const current = await db.aiProvider.findFirst({ where: { id, workspaceId }, select: { kind: true, baseUrl: true } });
  if (!current) throw notFound("provider");
  const next = fields(input);
  // A stored key must not travel to another address than the one it was entered for.
  if (!input.apiKey && (next.kind !== current.kind || next.baseUrl !== current.baseUrl)) {
    throw invalid("Enter the key again.", { apiKey: "The provider changed, so its key is needed." });
  }
  await db.aiProvider.update({ where: { id }, data: { ...next, ...(input.apiKey ? storedKey(input.apiKey) : {}) } });
}

export async function removeProvider(workspaceId: string, id: string): Promise<void> {
  const { count } = await workspaceDb(workspaceId).aiProvider.deleteMany({ where: { id, workspaceId } });
  if (!count) throw notFound("provider");
}

/** Providers left out of `ids` keep their order after the named ones. */
export async function orderProviders(workspaceId: string, ids: string[]): Promise<void> {
  await workspaceTx(workspaceId, async (tx) => {
    const rows = await tx.aiProvider.findMany({ where: { workspaceId }, orderBy: { position: "asc" }, select: { id: true } });
    const known = rows.map((row) => row.id);
    const order = [...ids.filter((id) => known.includes(id)), ...known.filter((id) => !ids.includes(id))];
    for (const [position, id] of order.entries()) await tx.aiProvider.update({ where: { id }, data: { position } });
  });
}

export async function aiConsent(workspaceId: string): Promise<boolean> {
  const row = await workspaceDb(workspaceId).workspace.findUnique({ where: { id: workspaceId }, select: { aiConsentAt: true } });
  return Boolean(row?.aiConsentAt);
}

/** Agreeing covers everything the workspace sends to its AI providers. Taking it back stops all of it at once. */
export async function setAiConsent(workspaceId: string, userId: string, agreed: boolean): Promise<void> {
  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: { aiConsentAt: agreed ? new Date() : null, aiConsentById: agreed ? userId : null },
  });
}
