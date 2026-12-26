import { api } from "@/lib/http/api";
import { resumeSending } from "@/lib/operations/pause";

/** Turns sending on again after a restore. Admins only. */
export const POST = api(async ({ context }) => resumeSending(context));
