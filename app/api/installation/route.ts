import { requireSettings } from "@/lib/access/require";
import { api } from "@/lib/http/api";
import { readInstallation } from "@/lib/operations/health";

/** How the parts of the installation and the connected services of this workspace are doing. */
export const GET = api(async ({ context }) => {
  requireSettings(context, "jobs");
  return readInstallation(context);
});
