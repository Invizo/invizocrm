import type { Prisma } from "@prisma/client";
import { saveSchedule } from "@/lib/calendar/schedule";
import type { CrmContext } from "@/lib/access/context";
import { workspaceDb } from "@/lib/db";
import { stamp } from "@/tests/support/people";

/** A published home. */
export const makeHome = (workspaceId: string, name: string, data: Partial<Prisma.PropertyUncheckedCreateInput> = {}) =>
  workspaceDb(workspaceId).property.create({
    data: {
      ...{ workspaceId, name, currency: "USD", status: "ACTIVE", purpose: "SALE", type: "apartment", price: 300_000 },
      ...{ city: "Porto", area: "Ribeira", bedrooms: 2, bathrooms: 1 },
      ...{ publicSlug: `home-${stamp()}`, publishedAt: new Date() },
      ...data,
    },
  });

/** Nine to five every day, viewings of half an hour, no notice needed. */
export const openAllWeek = (boss: CrmContext, userId: string, timeZone = "UTC") =>
  saveSchedule(boss, userId, {
    timeZone,
    hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, [["09:00", "17:00"]]])) as never,
    ...{ bufferMinutes: 0, viewingMinutes: 30, noticeMinutes: 0 },
  });
