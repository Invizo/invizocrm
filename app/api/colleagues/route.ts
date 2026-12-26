import { api } from "@/lib/http/api";
import { colleagues } from "@/lib/records/colleagues";

export const GET = api(async ({ context }) => colleagues(context));
