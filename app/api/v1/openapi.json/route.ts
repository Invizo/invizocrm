import { describeApi } from "@/lib/api/describe";
import { settings } from "@/lib/settings/env";

/** The description of the running version. It holds no data of any workspace, so it needs no key. */
export function GET() {
  return Response.json(describeApi(settings().APP_URL), { headers: { "Cache-Control": "public, max-age=300" } });
}
