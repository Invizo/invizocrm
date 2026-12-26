import type { Metadata } from "next";
import { NoAccess, NotFoundState } from "@/components/crm/page-state";
import { RoleEditor } from "@/components/settings/role-editor";
import { getCrmContext, readRules } from "@/lib/access/context";
import { maySettings } from "@/lib/access/permissions";
import { getT } from "@/lib/i18n/server";

export const metadata: Metadata = { title: "Role" };

/** An existing role, or a new one under /new, which can start as a copy. */
export default async function RolePage({ params, searchParams }: PageProps<"/settings/roles/[id]">) {
  const { access, db } = await getCrmContext();
  if (!maySettings(access, "roles")) return <NoAccess />;
  const { id } = await params;
  const { copy } = await searchParams;
  const wanted = id === "new" ? copy : id;
  const role = typeof wanted === "string" ? await db.role.findUnique({ where: { id: wanted } }) : null;
  if (wanted && !role) return <NotFoundState />;
  const t = await getT("settings");
  const isNew = id === "new";
  return (
    <RoleEditor
      id={isNew ? null : id}
      name={!role ? "" : isNew ? t("copyOf", { name: role.name }) : role.name}
      rules={role ? readRules(role) : { records: {}, permissions: {}, fields: {} }}
    />
  );
}
