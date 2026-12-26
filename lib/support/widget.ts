import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { WIDGET_KEY_PATTERN } from "@invizo/support-widget-types";
import { z } from "zod";
import { systemDb, workspaceDb } from "@/lib/db";
import { seal, readSecret } from "@/lib/security/encrypt";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { DOMAIN_HELP, MAX_DOMAINS, hostFromAddress, isDomain } from "@/lib/support/widget-domains";
import { LAUNCHER_WORDS, TAB_LABELS, WIDGET_LANGUAGES } from "@/lib/support/widget-strings";

export const PLATFORMS = ["html", "wordpress", "react"] as const;
export const LAUNCHERS = ["bubble", "tab", "hidden"] as const;
export const OFFLINE_MODES = ["form", "bot", "hide"] as const;

export const prechatFieldSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(30)
    .regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().trim().min(1).max(60),
  required: z.boolean(),
});
export const widgetSettingsSchema = z.object({
  allowedDomains: z
    .array(z.string().transform(hostFromAddress).refine(isDomain, DOMAIN_HELP))
    .transform((hosts) => [...new Set(hosts)])
    .refine((hosts) => hosts.length <= MAX_DOMAINS, `Allow at most ${MAX_DOMAINS} domains`),
  prechatFields: z.array(prechatFieldSchema).max(6),
  autoMessages: z.object({
    greeting: z.string().max(300).optional(),
    away: z.string().max(300).optional(),
    handoff: z.string().max(300).optional(),
  }),
  quickReplies: z
    .array(z.object({ keyword: z.string().trim().min(1).max(40), reply: z.string().trim().min(1).max(500) }))
    .max(20),
  autoCloseDays: z.number().int().min(1).max(90).nullable(),
  botFirst: z.boolean(),
  platform: z.enum(PLATFORMS).default("html"),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Use a color like #4f46e5")
    .nullable()
    .default(null),
  launcher: z.enum(LAUNCHERS).default("bubble"),
  side: z.enum(["left", "right"]).default("right"),
  languages: z.array(z.enum(WIDGET_LANGUAGES)).min(1, "Offer at least one language").max(WIDGET_LANGUAGES.length).default(["en"]),
  offlineMode: z.enum(OFFLINE_MODES).default("form"),
  greetingSeconds: z
    .number()
    .int()
    .min(5, "The greeting waits 5 to 300 seconds")
    .max(300, "The greeting waits 5 to 300 seconds")
    .nullable()
    .default(null),
  pathRules: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^\/[^\s*]*\*?$/, "Paths start with / and may end with *"),
    )
    .max(30)
    .default([]),
  secureMode: z.boolean().default(false),
  requireIdentity: z.boolean().default(false),
  headerTitle: z
    .string()
    .trim()
    .max(60, "Keep the title under 60 characters")
    .nullable()
    .default(null)
    .transform((title) => title || null),
  showTeam: z.boolean().default(false),
  headerPattern: z.boolean().default(false),
  askDetails: z.boolean().default(true),
  privacyText: z
    .string()
    .trim()
    .max(600, "Keep the privacy text under 600 characters")
    .nullable()
    .default(null)
    .transform((text) => text || null),
  privacyUrl: z
    .union([
      z.literal("").transform(() => null),
      z
        .string()
        .trim()
        .max(300)
        .regex(/^https?:\/\/\S+$/i, "Use a full web address that starts with https://"),
    ])
    .nullable()
    .default(null),
});
export type WidgetSettings = z.input<typeof widgetSettingsSchema>;

/** The color of a chat window nobody chose a color for: the indigo this product uses itself. */
export const DEFAULT_ACCENT = "#4F46E5";

const newKey = () => `wk_${randomBytes(18).toString("base64url")}`;

export async function ensureWidget(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const existing = await db.supportWidget.findUnique({ where: { websiteId: tenant.websiteId } });
  return existing ?? db.supportWidget.create({ data: { ...tenantWhere(tenant), key: newKey() } });
}

export async function saveWidget(tenant: Tenant, input: WidgetSettings) {
  const db = workspaceDb(tenant.workspaceId);
  const data = widgetSettingsSchema.parse(input);
  await ensureWidget(tenant);
  return db.supportWidget.update({
    where: { websiteId: tenant.websiteId },
    data: {
      ...data,
      languages: [...new Set(data.languages)],
      autoMessages: data.autoMessages,
      prechatFields: data.prechatFields,
      quickReplies: data.quickReplies,
    },
  });
}

const SECRET_PURPOSE = "support-widget";

/** A new secret replaces the old one at once. The plain value is returned here and never again. */
export async function rotateIdentitySecret(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  await ensureWidget(tenant);
  const secret = `sk_${randomBytes(32).toString("base64url")}`;
  await db.supportWidget.update({
    where: { websiteId: tenant.websiteId },
    data: { identitySecretEncrypted: seal(secret, SECRET_PURPOSE) },
  });
  return secret;
}

export const signUserId = (secret: string, userId: string) => createHmac("sha256", secret).update(userId).digest("hex");

/** Secure mode: the signature must be the hex HMAC-SHA256 of the user id made with the website's secret. */
export function identitySignatureValid(encryptedSecret: string | null, userId: string, signature: string | null | undefined) {
  // A secret this server's key cannot open is a failed check, not a server error.
  const secret = encryptedSecret ? readSecret(encryptedSecret, SECRET_PURPOSE) : null;
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature.toLowerCase(), "hex"), Buffer.from(signUserId(secret, userId), "hex"));
}

/** True when the path is covered by the rules; no rules means every page. */
export function pathAllowed(path: string, rules: string[]) {
  return (
    rules.length === 0 ||
    rules.some((rule) => (rule.endsWith("*") ? path.startsWith(rule.slice(0, -1)) : path === rule || path === `${rule}/`))
  );
}

type WidgetRow = NonNullable<Awaited<ReturnType<typeof getWidgetByKey>>>;
export type PublicWidgetConfig = ReturnType<typeof publicWidgetConfig>;

/** What the embed script may know. Built field by field so the secret, notify address and domains can never leak. */
export function publicWidgetConfig(
  widget: WidgetRow,
  extra: { botAccent: string | null; botGreeting: string | null; inHours: boolean; botFirst?: boolean },
) {
  const greeting = (widget.autoMessages as { greeting?: string }).greeting || extra.botGreeting || null;
  return {
    accent: widget.accentColor ?? extra.botAccent ?? DEFAULT_ACCENT,
    launcher: widget.launcher,
    side: widget.side === "left" ? "left" : "right",
    languages: widget.languages.length ? widget.languages : ["en"],
    labels: Object.fromEntries(
      (widget.languages.length ? widget.languages : ["en"]).map((l) => [
        l,
        TAB_LABELS[l as keyof typeof TAB_LABELS] ?? TAB_LABELS.en,
      ]),
    ),
    words: Object.fromEntries(
      (widget.languages.length ? widget.languages : ["en"]).map((l) => [
        l,
        LAUNCHER_WORDS[l as keyof typeof LAUNCHER_WORDS] ?? LAUNCHER_WORDS.en,
      ]),
    ),
    // A bot that answers first keeps the chat open when the team is away.
    offlineMode: extra.botFirst && widget.offlineMode === "form" ? "bot" : widget.offlineMode,
    inHours: extra.inHours,
    greeting: widget.greetingSeconds && greeting ? { seconds: widget.greetingSeconds, text: greeting } : null,
    paths: widget.pathRules,
    requireIdentity: widget.requireIdentity,
  };
}

export async function loadPublicConfig(widget: WidgetRow, now = new Date()) {
  const { withinBusinessHours } = await import("@/lib/support/presence");
  const { websiteRules } = await import("@/lib/support/effective-settings");
  const [{ hours }, bot] = await Promise.all([
    websiteRules({ workspaceId: widget.workspaceId, websiteId: widget.websiteId }),
    workspaceDb(widget.workspaceId).supportBot.findUnique({
      where: { websiteId: widget.websiteId },
      select: { enabled: true, greeting: true, accentColor: true, answerMode: true },
    }),
  ]);
  const live = Boolean(bot?.enabled);
  return publicWidgetConfig(widget, {
    botAccent: bot?.accentColor ?? null,
    botGreeting: live ? bot!.greeting : null,
    botFirst: live && bot!.answerMode === "ai_first",
    inHours: withinBusinessHours(hours, now),
  });
}

/** The old key stops working at once; embeds must be updated. */
export async function rotateKey(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  await ensureWidget(tenant);
  return db.supportWidget.update({ where: { websiteId: tenant.websiteId }, data: { key: newKey() }, select: { key: true } });
}

/** The key is public and names no workspace, so this look-up runs across all of them. */
export async function getWidgetByKey(key: string) {
  if (!WIDGET_KEY_PATTERN.test(key)) return null;
  // An archived website's embed code reads as unknown, so the widget stops loading at once.
  return systemDb().supportWidget.findFirst({ where: { key, website: { archivedAt: null } } });
}

const NOTED_EVERY_MS = 60_000;

/** Remembers which website loaded the chat, or tried to, for the installation check. */
export async function noteLoad(widget: WidgetRow, origin: string, allowed: boolean, now = new Date()) {
  const [at, on] = allowed ? [widget.loadedAt, widget.loadedOn] : [widget.refusedAt, widget.refusedOn];
  if (on === origin && at && now.getTime() - at.getTime() < NOTED_EVERY_MS) return;
  // An allowed website clears an earlier refusal of the same address.
  const cleared = allowed && widget.refusedOn === origin ? { refusedAt: null, refusedOn: null } : {};
  await workspaceDb(widget.workspaceId).supportWidget.update({
    where: { websiteId: widget.websiteId },
    data: allowed ? { loadedAt: now, loadedOn: origin, ...cleared } : { refusedAt: now, refusedOn: origin },
  });
}

/** Exact host or `*.example.com` subdomain; an empty list allows nothing. */
export function originAllowed(origin: string | null | undefined, allowed: string[]) {
  if (!origin || allowed.length === 0) return false;
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowed.some((rule) =>
    rule.startsWith("*.") ? host.endsWith(rule.slice(1)) && host.length > rule.length - 1 : host === rule,
  );
}

/** First keyword contained in the message wins; no model involved. */
export function matchQuickReply(message: string, replies: { keyword: string; reply: string }[]) {
  const text = message.toLowerCase();
  return replies.find((r) => text.includes(r.keyword.toLowerCase()))?.reply ?? null;
}
