import type { Metadata } from "next";
import { NoRoleYet } from "@/components/crm/page-state";
import { ResultsPage } from "@/components/crm/results/results-page";
import { getCrmContext } from "@/lib/access/context";
import { supportMember } from "@/lib/support/access";
import { hasNoAccess } from "@/lib/access/permissions";

export const metadata: Metadata = { title: "Results" };

export default async function ResultsRoute() {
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
  return <ResultsPage />;
}
