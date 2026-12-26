import type { Metadata } from "next";
import { NoAccess } from "@/components/crm/page-state";
import { ImportRecords } from "@/components/crm/records/import-records";
import { getCrmContext } from "@/lib/access/context";
import { maySettings, mayCreate, permission } from "@/lib/access/permissions";
import { DEFINITIONS } from "@/lib/records/definitions";
import { importFields } from "@/lib/records/import";

export const metadata: Metadata = { title: "Import" };

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const context = await getCrmContext();
  const { type } = await searchParams;
  const kinds = Object.values(DEFINITIONS)
    .filter((definition) => !definition.noImport && mayCreate(context.access, definition.type))
    .map((definition) => ({
      slug: definition.slug,
      fields: importFields(context, definition).map((field) => field.name),
    }));
  if (!permission(context.access, "import") || !kinds.length) return <NoAccess />;
  const initial = kinds.find((kind) => kind.slug === type) ?? kinds[0];
  return <ImportRecords initial={initial.slug} kinds={kinds} moveIn={maySettings(context.access, "workspace")} />;
}
