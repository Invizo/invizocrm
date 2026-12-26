import { api } from "@/lib/http/api";
import { listImports } from "@/lib/records/import";

export const GET = api(async ({ context }) => ({ imports: await listImports(context) }));
