import type { Prisma } from "@prisma/client";
import { notFound } from "@/lib/http/errors";
import type { RecordDefinition } from "@/lib/records/definitions";
import type { By } from "@/lib/records/engine";
import type { ViewState } from "@/lib/records/requests";

export type SavedViewRow = { id: string; name: string; state: ViewState };
type Own = By & { db: import("@/lib/db").WorkspaceDb };

/** Views belong to the person who saved them. */
export async function listViews(by: Own, definition: RecordDefinition): Promise<SavedViewRow[]> {
  const found = await by.db.savedView.findMany({
    where: { userId: by.access.userId, recordType: definition.type },
    orderBy: { name: "asc" },
  });
  return found.map((view) => ({ id: view.id, name: view.name, state: view.state as ViewState }));
}

/** Saving under a name that exists replaces it. */
export async function saveView(by: Own, definition: RecordDefinition, name: string, state: ViewState): Promise<string> {
  const key = { workspaceId: by.workspaceId, userId: by.access.userId, recordType: definition.type, name };
  const value = state as Prisma.InputJsonValue;
  const view = await by.db.savedView.upsert({
    where: { workspaceId_userId_recordType_name: key },
    create: { ...key, state: value },
    update: { state: value },
  });
  return view.id;
}

export async function deleteView(by: Own, id: string): Promise<void> {
  const { count } = await by.db.savedView.deleteMany({ where: { id, userId: by.access.userId } });
  if (!count) throw notFound("This view");
}
