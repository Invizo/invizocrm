import { z } from "zod";
import { notFound } from "@/lib/http/errors";
import { definitionOf, type RecordDefinition } from "@/lib/records/definitions";
import type { ListQuery } from "@/lib/records/engine";

export function definitionFromPath(slug: string): RecordDefinition {
  const definition = definitionOf(slug);
  if (!definition) throw notFound("This page");
  return definition;
}

/** `?q=ana&sort=name&dir=asc&page=2&f.status=NEW` */
export function listQueryOf(url: string): ListQuery {
  const query = new URL(url).searchParams;
  const filters = Object.fromEntries(
    [...query].filter(([key]) => key.startsWith("f.")).map(([key, value]) => [key.slice(2), value]),
  );
  return {
    q: query.get("q") ?? undefined,
    sort: query.get("sort") ?? undefined,
    dir: query.get("dir") === "asc" ? "asc" : query.get("dir") === "desc" ? "desc" : undefined,
    page: Number(query.get("page") ?? 1),
    filters,
  };
}

const id = z.string().max(40);
/** The record's own fields are checked against its definition by the engine. */
export const recordInput = z.looseObject({
  assignedToId: id.nullable().optional(),
  teamIds: z.array(id).max(100).optional(),
  collaboratorIds: z.array(id).max(100).optional(),
  agentIds: z.array(id).max(100).optional(),
});

export const bulkInput = z.object({
  ids: z.array(id).max(500),
  action: z.enum(["assign", "status", "tag", "delete"]),
  value: z.string().max(100).optional(),
});

export const viewInput = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(60),
  state: z.object({
    q: z.string().max(100).optional(),
    filters: z.record(z.string().max(40), z.string().max(100)).optional(),
    sort: z.string().max(40).optional(),
    dir: z.enum(["asc", "desc"]).optional(),
    columns: z.array(z.string().max(40)).max(40).optional(),
  }),
});
export type ViewState = z.infer<typeof viewInput>["state"];
