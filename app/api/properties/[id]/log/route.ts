import { api } from "@/lib/http/api";
import { propertyLog } from "@/lib/properties/log";

export const GET = api<{ id: string }>(async ({ context, params }) => propertyLog(context, params.id));
