import type { Metadata } from "next";
import { NoRoleYet } from "@/components/crm/page-state";
import { TodayPage } from "@/components/crm/today/today-page";
import { getCrmContext } from "@/lib/access/context";
import { supportMember } from "@/lib/support/access";
import { hasNoAccess, mayCreate } from "@/lib/access/permissions";
import { readLayout } from "@/lib/today/widget-data";

export const metadata: Metadata = { title: "Today" };

export default async function TodayRoute() {
  const context = await getCrmContext();
  const { access, db } = context;
  if (hasNoAccess(access) && !(await supportMember(context))) {
    const admins = await db.membership.findMany({
      where: { kind: "ADMIN", deactivatedAt: null },
      include: { user: { select: { name: true } } },
      take: 5,
    });
    return <NoRoleYet admins={admins.map((admin) => admin.user.name)} />;
  }
  return <TodayPage layout={await readLayout(context, mayCreate(access, "lead"))} />;
}
