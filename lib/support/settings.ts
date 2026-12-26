import { Prisma } from "@prisma/client";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { aiConsent } from "@/lib/ai/providers";
import { codeIsFixed, websiteCode } from "@/lib/support/website-codes";
import type { SettingsValue, WorkspaceSettingsValue } from "@/lib/support/settings-schema";
import { websiteOverrides, websiteRules, workspaceSupportSettings } from "@/lib/support/effective-settings";
import type { BusinessHours, FirstReplyTargets } from "@/lib/support/targets";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { translationSettings, type TranslationSettings } from "@/lib/support/ticket-translation";
import { translationAvailability, type TranslateDeps, type TranslationAvailability } from "@/lib/support/translate";

export type SupportSettingsView = {
  firstReplyMinutes: FirstReplyTargets;
  resolutionMinutes: FirstReplyTargets;
  businessHours: BusinessHours;
  topicRouting: Record<string, string[]>;
  agentOnlyTags: string[];
  aiConsent: boolean;
  translation: TranslationSettings;
  /** Whether translation can run: a provider is configured and the workspace allows AI use. */
  translationAvailability: TranslationAvailability;
  /** The workspace values a website falls back to, shown beside its "Use workspace default" choice. */
  workspaceDefaults: {
    firstReplyMinutes: FirstReplyTargets;
    resolutionMinutes: FirstReplyTargets;
    businessHours: BusinessHours;
    translation: TranslationSettings;
  };
  /** Which settings this website sets itself rather than inheriting. */
  overrides: { targets: boolean; resolution: boolean; hours: boolean; translation: boolean };
  referenceCode: string | null;
  /** True once the website has a conversation: its code can no longer change. */
  referenceCodeFixed: boolean;
};

export async function getSettings(tenant: Tenant): Promise<SupportSettingsView> {
  const [rules, workspace, overrides] = await Promise.all([
    websiteRules(tenant),
    workspaceSupportSettings(tenant.workspaceId),
    websiteOverrides(tenant),
  ]);
  return {
    firstReplyMinutes: rules.targets,
    resolutionMinutes: rules.resolution,
    businessHours: rules.hours,
    topicRouting: rules.routing,
    agentOnlyTags: rules.agentOnlyTags,
    translation: rules.translation,
    workspaceDefaults: {
      firstReplyMinutes: workspace.targets,
      resolutionMinutes: workspace.resolution,
      businessHours: workspace.hours,
      translation: workspace.translation,
    },
    overrides,
    translationAvailability: await translationAvailability(tenant.workspaceId),
    referenceCode: await websiteCode(tenant),
    referenceCodeFixed: await codeIsFixed(tenant),
    aiConsent: await aiConsent(tenant.workspaceId),
  };
}

export class TranslationBlockedError extends Error {
  constructor(availability: Exclude<TranslationAvailability, "ready">) {
    super(
      availability === "no_provider"
        ? "Translation cannot be turned on: no AI provider is set up yet."
        : "Agree to send texts to the AI provider before turning translation on.",
    );
    this.name = "TranslationBlockedError";
  }
}

/** Turning translation on needs somewhere to send text and permission to. Leaving it on never blocks other settings. */
async function checkTurningOn(workspaceId: string, turningOn: boolean, deps: TranslateDeps) {
  if (!turningOn) return;
  const availability = await translationAvailability(workspaceId, deps);
  if (availability !== "ready") throw new TranslationBlockedError(availability);
}

export async function checkTranslationSwitch(
  tenant: Tenant,
  value: Pick<SettingsValue, "translation">,
  deps: TranslateDeps = {},
) {
  await checkTurningOn(
    tenant.workspaceId,
    Boolean(value.translation?.enabled) && !(await translationSettings(tenant)).enabled,
    deps,
  );
}

export async function checkWorkspaceTranslationSwitch(
  workspaceId: string,
  value: Pick<WorkspaceSettingsValue, "translation">,
  deps: TranslateDeps = {},
) {
  await checkTurningOn(
    workspaceId,
    value.translation.enabled && !(await workspaceSupportSettings(workspaceId)).translation.enabled,
    deps,
  );
}

const jsonOrInherit = (value: object | null | undefined) =>
  value === undefined ? undefined : value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);

/** A website's own settings. Hours, targets and translation set to null go back to the workspace default. */
export async function saveSettings(tenant: Tenant, value: SettingsValue, deps: TranslateDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  await checkTranslationSwitch(tenant, value, deps);
  const data: Prisma.SupportSettingsUpdateInput = {
    firstReplyMinutes: jsonOrInherit(value.firstReplyMinutes),
    resolutionMinutes: jsonOrInherit(value.resolutionMinutes),
    businessHours: jsonOrInherit(value.businessHours),
    ...(value.translation === null ? { translateCustom: false } : {}),
    ...(value.translation
      ? {
          translateCustom: true,
          translateEnabled: value.translation.enabled,
          teamLanguage: value.translation.teamLanguage,
          translateReview: value.translation.review,
          translateMark: value.translation.mark,
        }
      : {}),
  };
  await db.supportSettings.upsert({
    where: { websiteId: tenant.websiteId },
    update: data,
    create: {
      ...tenantWhere(tenant),
      ...(data as Omit<Prisma.SupportSettingsUncheckedCreateInput, "workspaceId" | "websiteId">),
    },
  });
}

/** Support › Settings: the defaults for every website of the workspace. */
export async function saveWorkspaceSettings(workspaceId: string, value: WorkspaceSettingsValue, deps: TranslateDeps = {}) {
  const db = workspaceDb(workspaceId);
  await checkWorkspaceTranslationSwitch(workspaceId, value, deps);
  const data = {
    firstReplyMinutes: value.firstReplyMinutes as Prisma.InputJsonValue,
    ...(value.resolutionMinutes ? { resolutionMinutes: value.resolutionMinutes as Prisma.InputJsonValue } : {}),
    businessHours: value.businessHours as Prisma.InputJsonValue,
    translateEnabled: value.translation.enabled,
    teamLanguage: value.translation.teamLanguage,
    translateReview: value.translation.review,
    translateMark: value.translation.mark,
    ...(value.topicRouting ? { topicRouting: value.topicRouting as Prisma.InputJsonValue } : {}),
    ...(value.agentOnlyTags ? { agentOnlyTags: [...new Set(value.agentOnlyTags)] } : {}),
  };
  await db.supportWorkspaceSettings.upsert({ where: { workspaceId }, update: data, create: { workspaceId, ...data } });
}

export class MacroConflictError extends Error {
  constructor(message = "A saved reply with that name already exists") {
    super(message);
    this.name = "MacroConflictError";
  }
}

export class MacroWebsiteError extends Error {
  constructor() {
    super("That website is not in this workspace");
    this.name = "MacroWebsiteError";
  }
}

export type MacroInput = { name: string; body: string; websiteId: number | null };
const MACRO = { id: true, name: true, body: true, websiteId: true } as const;

/** The replies offered in one website's conversations: those for every website plus its own. */
export function macrosFor(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  return db.supportMacro.findMany({
    where: { workspaceId: tenant.workspaceId, OR: [{ websiteId: null }, { websiteId: tenant.websiteId }] },
    orderBy: { name: "asc" },
    select: MACRO,
  });
}

/** The whole library, for Support › Settings. */
export function listMacros(workspaceId: string) {
  const db = workspaceDb(workspaceId);
  return db.supportMacro.findMany({ where: { workspaceId }, orderBy: [{ name: "asc" }], select: MACRO });
}

type Tx = Prisma.TransactionClient;

/**
 * A reply for every website clashes with any reply of that name; a reply for one website clashes with a shared one
 * or one of that website. One workspace saves one reply at a time, so two saves cannot both pass the check.
 */
async function checkMacro(tx: Tx, workspaceId: string, input: MacroInput, exceptId?: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-macro:${workspaceId}`}))`;
  if (
    input.websiteId !== null &&
    !(await tx.website.findFirst({ where: { id: input.websiteId, workspaceId }, select: { id: true } }))
  )
    throw new MacroWebsiteError();
  const clash = await tx.supportMacro.findFirst({
    where: {
      workspaceId,
      name: { equals: input.name, mode: "insensitive" },
      ...(exceptId ? { id: { not: exceptId } } : {}),
      ...(input.websiteId === null ? {} : { OR: [{ websiteId: null }, { websiteId: input.websiteId }] }),
    },
    select: { websiteId: true },
  });
  if (!clash) return;
  throw new MacroConflictError(
    input.websiteId === null && clash.websiteId !== null
      ? "A website already has a saved reply with that name. Rename one of them first."
      : clash.websiteId === null && input.websiteId !== null
        ? "A saved reply for all websites already has that name"
        : undefined,
  );
}

async function guard<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new MacroConflictError();
    throw error;
  }
}

export function createMacro(workspaceId: string, input: MacroInput) {
  return guard(() =>
    workspaceTx(workspaceId, async (tx) => {
      await checkMacro(tx, workspaceId, input);
      return tx.supportMacro.create({ data: { workspaceId, ...input }, select: { id: true } });
    }),
  );
}

export async function updateMacro(workspaceId: string, id: string, input: MacroInput) {
  return guard(() =>
    workspaceTx(workspaceId, async (tx) => {
      if (!(await tx.supportMacro.findFirst({ where: { id, workspaceId }, select: { id: true } }))) return false;
      await checkMacro(tx, workspaceId, input, id);
      await tx.supportMacro.update({ where: { id }, data: input });
      return true;
    }),
  );
}

export async function deleteMacro(workspaceId: string, id: string) {
  const db = workspaceDb(workspaceId);
  const { count } = await db.supportMacro.deleteMany({ where: { id, workspaceId } });
  return count > 0;
}
