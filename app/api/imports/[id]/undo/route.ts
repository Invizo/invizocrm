import { api } from "@/lib/http/api";
import { undoImport } from "@/lib/records/import";

export const POST = api<{ id: string }>(async ({ context, params }) => undoImport(context, params.id));
