import { notFound } from "next/navigation";
import { NoAccess } from "@/components/crm/page-state";
import { RecordDetail } from "@/components/crm/records/record-detail";
import { RecordList } from "@/components/crm/records/record-list";
import type { FieldAccess } from "@/components/crm/records/shared";
import { getCrmContext } from "@/lib/access/context";
import { levelOf, type Access } from "@/lib/access/permissions";
import { ApiError } from "@/lib/http/errors";
import { DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";
import { getRecord, mayRead, mayWrite, type RecordView } from "@/lib/records/engine";

const fieldsFor = (access: Access, definition: RecordDefinition): FieldAccess => ({
  readable: definition.fields.filter((field) => mayRead(access, definition, field.name)).map((field) => field.name),
  writable: definition.fields.filter((field) => mayWrite(access, definition, field.name)).map((field) => field.name),
});

export async function RecordListPage({ slug }: { slug: RecordDefinition["slug"] }) {
  const { access } = await getCrmContext();
  const definition = DEFINITIONS[slug];
  if (levelOf(access, definition.type, "read") === "no") return <NoAccess />;
  return <RecordList slug={slug} access={fieldsFor(access, definition)} />;
}

export async function RecordDetailPage({ slug, id }: { slug: RecordDefinition["slug"]; id: string }) {
  const context = await getCrmContext();
  const definition = DEFINITIONS[slug];
  let record: RecordView;
  try {
    record = await getRecord(context, definition, id);
  } catch (error) {
    // Hidden and missing records look the same.
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  return <RecordDetail key={id} slug={slug} access={fieldsFor(context.access, definition)} initial={record} />;
}
