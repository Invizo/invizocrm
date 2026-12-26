import { api } from "@/lib/http/api";
import { listPeople } from "@/lib/workspace/people";

/** Everyone in the workspace, for choosing who a record belongs to. Admins also get what they manage. */
export const GET = api(async ({ context }) => listPeople(context));
