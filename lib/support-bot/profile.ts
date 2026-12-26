import { z } from "zod";
import { aiConsent, listProviders, readyProviders } from "@/lib/ai/providers";
import { workspaceDb } from "@/lib/db";
import { answerableSources } from "@/lib/support-bot/sources";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

export type BotProfile = {
  name: string;
  tone: string;
  topics: string[];
  sensitiveTopics: string[];
  minConfidence: number;
  modelConsent: boolean;
  answerMode?: AnswerMode;
};
export const ANSWER_MODES = ["assist", "ai_first"] as const;
export type AnswerMode = (typeof ANSWER_MODES)[number];

export const DEFAULT_PROFILE: BotProfile = {
  name: "Assistant",
  tone: "friendly and concise",
  topics: [],
  sensitiveTopics: ["complaint", "offer or price negotiation", "contract terms", "legal", "privacy"],
  minConfidence: 0.6,
  modelConsent: true,
};

export class BotSetupError extends Error {
  constructor(
    readonly code: "no_source" | "no_test" | "no_provider" | "no_consent" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "BotSetupError";
  }
}

export const DEFAULT_GREETING = "Hello. Ask about a home, an area or a viewing.";

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(40),
  greeting: z.string().trim().min(1).max(300),
  tone: z.string().trim().min(1).max(120),
  topics: z.array(z.string().trim().min(1).max(60)).max(20),
  sensitiveTopics: z.array(z.string().trim().min(1).max(60)).max(30),
  answerMode: z.enum(ANSWER_MODES).optional(),
  minConfidence: z.number().min(0.3).max(0.95),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Use a color like #4f46e5")
    .nullable(),
});
export type ProfileInput = z.infer<typeof profileSchema>;

/** What still stands between the chatbot and its first visitor, in the order a manager would do it. */
async function missingSetup(tenant: Tenant, readySources: number, tested: boolean) {
  if (!(await listProviders(tenant.workspaceId)).length)
    return new BotSetupError("no_provider", "Set up an AI provider for the workspace first.");
  if (!(await aiConsent(tenant.workspaceId)))
    return new BotSetupError("no_consent", "Agree to send questions to the AI provider first.");
  if (!(await readyProviders(tenant.workspaceId)).length)
    return new BotSetupError("no_provider", "The key of the AI provider cannot be read. Enter it again.");
  if (readySources === 0) return new BotSetupError("no_source", "Add a source and wait for it to be ready first.");
  if (!tested) return new BotSetupError("no_test", "Ask the chatbot a test question it can answer first.");
  return null;
}

export async function getBot(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const bot = await db.supportBot.findUnique({ where: { websiteId: tenant.websiteId } });
  const readySources = await db.botSource.count({
    where: { ...answerableSources(tenant), status: "READY", passageCount: { gt: 0 } },
  });
  const missing = await missingSetup(tenant, readySources, Boolean(bot?.testPassedAt));
  return {
    bot: bot ?? {
      enabled: false,
      ...DEFAULT_PROFILE,
      answerMode: "assist",
      greeting: DEFAULT_GREETING,
      testPassedAt: null as Date | null,
      accentColor: null as string | null,
    },
    readySources,
    canEnable: missing === null,
    missing: missing && { code: missing.code, message: missing.message },
  };
}

export async function toProfile(tenant: Tenant): Promise<BotProfile> {
  const bot = (await workspaceDb(tenant.workspaceId).supportBot.findUnique({ where: { websiteId: tenant.websiteId } })) ?? {
    ...DEFAULT_PROFILE,
    answerMode: "assist",
  };
  return {
    name: bot.name,
    tone: bot.tone,
    topics: bot.topics,
    sensitiveTopics: bot.sensitiveTopics,
    minConfidence: bot.minConfidence,
    modelConsent: await aiConsent(tenant.workspaceId),
    answerMode: bot.answerMode as AnswerMode,
  };
}

export async function saveProfile(tenant: Tenant, input: ProfileInput) {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) throw new BotSetupError("invalid", parsed.error.issues[0]?.message ?? "Check the chatbot settings");
  return workspaceDb(tenant.workspaceId).supportBot.upsert({
    where: { websiteId: tenant.websiteId },
    create: { ...tenantWhere(tenant), ...parsed.data },
    update: parsed.data,
  });
}

/** An answered test question unlocks turning the chatbot on; it is stored on the bot row, created with defaults if needed. */
export async function markTestPassed(tenant: Tenant) {
  await workspaceDb(tenant.workspaceId).supportBot.upsert({
    where: { websiteId: tenant.websiteId },
    create: { ...tenantWhere(tenant), testPassedAt: new Date() },
    update: { testPassedAt: new Date() },
  });
}

export async function setEnabled(tenant: Tenant, enabled: boolean) {
  if (enabled) {
    const { readySources, bot } = await getBot(tenant);
    const missing = await missingSetup(tenant, readySources, Boolean(bot.testPassedAt));
    if (missing) throw missing;
  }
  // Without a row there is nothing to turn off.
  await workspaceDb(tenant.workspaceId).supportBot.updateMany({ where: { websiteId: tenant.websiteId }, data: { enabled } });
}
