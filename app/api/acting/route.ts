import { readSession } from "@/lib/access/context";
import { stopActing } from "@/lib/auth/acting";
import { api } from "@/lib/http/api";

/** Ends "log in as" and returns to the admin's own view. */
export const DELETE = api(async () => stopActing((await readSession())!));
