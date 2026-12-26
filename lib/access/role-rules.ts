import { z } from "zod";
import {
  atMostRead,
  LEVELS,
  REACH_PERMISSIONS,
  REACHES,
  RECORD_TYPES,
  SWITCH_PERMISSIONS,
  type ReachPermission,
  type SwitchPermission,
} from "@/lib/access/permissions";

/** Checks a role that comes from the browser or the database. */
const level = z.enum(LEVELS);
const reach = z.enum(REACHES);
export const roleRules = z.object({
  records: z.partialRecord(
    z.enum(RECORD_TYPES),
    z.union([
      z.literal("off"),
      z
        .object({ create: z.boolean(), read: level, edit: level, delete: level, stream: level })
        .strict()
        .transform((rights) => atMostRead(rights)),
    ]),
  ),
  permissions: z
    .object({
      ...Object.fromEntries(REACH_PERMISSIONS.map((name) => [name, reach])),
      ...Object.fromEntries(SWITCH_PERMISSIONS.map((name) => [name, z.boolean()])),
    } as Record<ReachPermission, typeof reach> & Record<SwitchPermission, z.ZodBoolean>)
    .partial()
    .strict(),
  fields: z.partialRecord(
    z.enum(RECORD_TYPES),
    z.record(z.string().max(80), z.object({ read: z.boolean().optional(), edit: z.boolean().optional() }).strict()),
  ),
});
