import { api } from "@/lib/http/api";
import { readWidget } from "@/lib/today/widget-data";

export const GET = api<{ widget: string }>(({ context, params }) => readWidget(context, params.widget));
