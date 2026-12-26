import { api } from "@/lib/http/api";
import { readIntake, renewHook } from "@/lib/intake/connections";

export const GET = api(({ context }) => readIntake(context));
/** A new address for forwarded emails; the old one stops working. */
export const POST = api(({ context }) => renewHook(context));
