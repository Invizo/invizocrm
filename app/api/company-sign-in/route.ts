import { requireSettings } from "@/lib/access/require";
import { callbackAddress, companyInput, mayCreatePeople, saveCompanySignIn, signOutAddress } from "@/lib/auth/company/config";
import { api, readBody } from "@/lib/http/api";
import { settings } from "@/lib/settings/env";

export const GET = api(async ({ context }) => {
  requireSettings(context, "signIn");
  const row = await context.db.companySignIn.findFirst();
  const {
    secret,
    updatedAt: _changed,
    workspaceId: _here,
    ...saved
  } = row ?? { secret: null, updatedAt: null, workspaceId: null };
  return {
    // The secret never leaves the server. The page only shows that one is stored.
    saved: row ? { ...saved, hasSecret: secret !== null } : null,
    callbackAddress: callbackAddress(),
    signOutAddress: signOutAddress(context.workspaceId),
    signInAddress: `${settings().APP_URL}/sign-in${settings().PUBLIC_SIGN_UP ? `?agency=${context.workspace.slug}` : ""}`,
    mayCreatePeople: mayCreatePeople(),
  };
});

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "signIn");
  await saveCompanySignIn(context, await readBody(request, companyInput));
});
