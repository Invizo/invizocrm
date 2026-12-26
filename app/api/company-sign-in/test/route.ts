import { requireSettings } from "@/lib/access/require";
import { companyInput, withSecret } from "@/lib/auth/company/config";
import { testDirectory } from "@/lib/auth/company/ldap";
import { testProvider } from "@/lib/auth/company/oidc";
import { api, readBody } from "@/lib/http/api";
import { limitUse } from "@/lib/security/rate-limit";

/** Tries the entered values without saving them. */
export const POST = api(async ({ request, context }) => {
  requireSettings(context, "signIn");
  await limitUse(`company-test:${context.workspaceId}`, 30, 600);
  const input = await readBody(request, companyInput);
  const company = await withSecret(context.workspaceId, input);
  await (input.method === "OIDC" ? testProvider(company) : testDirectory(company));
});
