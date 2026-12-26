import { branchHours } from "@/lib/workspace/branches";
import type { Prisma } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import type { TopicRouting } from "@/lib/support/routing";
import {
  DEFAULT_HOURS,
  DEFAULT_RESOLUTION,
  DEFAULT_TARGETS,
  type BusinessHours,
  type FirstReplyTargets,
} from "@/lib/support/targets";
import type { Tenant } from "@/lib/support/tenant";

export type TranslationSettings = { enabled: boolean; teamLanguage: string; review: boolean; mark: boolean };

/** The rules one website runs on: its own value where it has one, otherwise the workspace default. */
export type SupportRules = {
  targets: FirstReplyTargets;
  /** Time-to-solve targets per priority, in business minutes. */
  resolution: FirstReplyTargets;
  hours: BusinessHours;
  translation: TranslationSettings;
  agentOnlyTags: string[];
  routing: TopicRouting;
};

export type WorkspaceSupportSettings = Omit<SupportRules, "routing"> & { topicRouting: TopicRouting };

type Db = Pick<Prisma.TransactionClient, "supportSettings" | "branch" | "supportWorkspaceSettings" | "workspace">;

const DEFAULT_TRANSLATION: TranslationSettings = { enabled: false, teamLanguage: "en", review: true, mark: true };

const targetsOf = (value: Prisma.JsonValue | null | undefined): FirstReplyTargets | null =>
  value && typeof value === "object" ? { ...DEFAULT_TARGETS, ...(value as Partial<FirstReplyTargets>) } : null;
const resolutionOf = (value: Prisma.JsonValue | null | undefined): FirstReplyTargets | null =>
  value && typeof value === "object" ? { ...DEFAULT_RESOLUTION, ...(value as Partial<FirstReplyTargets>) } : null;
const hoursOf = (value: Prisma.JsonValue | null | undefined): BusinessHours | null =>
  value && typeof value === "object" ? (value as BusinessHours) : null;

type TranslateRow = { translateEnabled: boolean; teamLanguage: string; translateReview: boolean; translateMark: boolean };
const translationOf = (row: TranslateRow): TranslationSettings => ({
  enabled: row.translateEnabled,
  teamLanguage: row.teamLanguage,
  review: row.translateReview,
  mark: row.translateMark,
});

/** The workspace defaults; a workspace that never saved them gets the built-in ones (no row is written on read). */
export async function workspaceSupportSettings(
  workspaceId: string,
  db: Db = workspaceDb(workspaceId),
): Promise<WorkspaceSupportSettings> {
  const [row, workspace] = await Promise.all([
    db.supportWorkspaceSettings.findUnique({ where: { workspaceId } }),
    db.workspace.findUnique({ where: { id: workspaceId }, select: { timeZone: true } }),
  ]);
  return {
    targets: targetsOf(row?.firstReplyMinutes) ?? DEFAULT_TARGETS,
    resolution: resolutionOf(row?.resolutionMinutes) ?? DEFAULT_RESOLUTION,
    hours: hoursOf(row?.businessHours) ?? { ...DEFAULT_HOURS, timezone: workspace?.timeZone ?? DEFAULT_HOURS.timezone },
    translation: row ? translationOf(row) : DEFAULT_TRANSLATION,
    agentOnlyTags: row?.agentOnlyTags ?? [],
    topicRouting: ((row?.topicRouting as TopicRouting | null) ?? {}) as TopicRouting,
  };
}

/** Rules for several websites of one workspace: one workspace read and one website read. */
export async function supportRules(
  workspaceId: string,
  websiteIds: number[],
  db: Db = workspaceDb(workspaceId),
): Promise<(websiteId: number) => SupportRules> {
  const [workspace, offices, rows] = await Promise.all([
    workspaceSupportSettings(workspaceId, db),
    branchHours(db, websiteIds),
    websiteIds.length
      ? db.supportSettings.findMany({
          where: { workspaceId, websiteId: { in: [...new Set(websiteIds)] } },
          select: {
            websiteId: true,
            firstReplyMinutes: true,
            resolutionMinutes: true,
            businessHours: true,
            translateCustom: true,
            translateEnabled: true,
            teamLanguage: true,
            translateReview: true,
            translateMark: true,
          },
        })
      : Promise.resolve([]),
  ]);
  const byWebsite = new Map(rows.map((row) => [row.websiteId, row]));
  return (websiteId) => {
    const row = byWebsite.get(websiteId);
    return {
      targets: targetsOf(row?.firstReplyMinutes) ?? workspace.targets,
      resolution: resolutionOf(row?.resolutionMinutes) ?? workspace.resolution,
      hours: hoursOf(row?.businessHours) ?? offices.get(websiteId) ?? workspace.hours,
      translation: row?.translateCustom ? translationOf(row) : workspace.translation,
      agentOnlyTags: workspace.agentOnlyTags,
      routing: workspace.topicRouting,
    };
  };
}

/** Rules for one website. */
export async function websiteRules(tenant: Tenant, db: Db = workspaceDb(tenant.workspaceId)): Promise<SupportRules> {
  return (await supportRules(tenant.workspaceId, [tenant.websiteId], db))(tenant.websiteId);
}

/** Which of the three overridable settings this website sets itself. */
export async function websiteOverrides(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const row = await db.supportSettings.findUnique({
    where: { websiteId: tenant.websiteId },
    select: { workspaceId: true, firstReplyMinutes: true, resolutionMinutes: true, businessHours: true, translateCustom: true },
  });
  const own = row?.workspaceId === tenant.workspaceId ? row : null;
  return {
    targets: own?.firstReplyMinutes != null,
    resolution: own?.resolutionMinutes != null,
    hours: own?.businessHours != null,
    translation: own?.translateCustom ?? false,
  };
}
