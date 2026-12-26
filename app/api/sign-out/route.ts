import { readSession } from "@/lib/access/context";
import { enabledCompany } from "@/lib/auth/company/config";
import { leaveAddress } from "@/lib/auth/company/oidc";
import { auth } from "@/lib/auth/server";
import { openApi } from "@/lib/http/api";

/** Ends the session here and answers where to go: with a company account, to the provider so it ends there too. */
export const POST = openApi(async ({ request }) => {
  const session = await readSession();
  const signedOut = await auth().api.signOut({ headers: request.headers, asResponse: true });
  let to = "/sign-in";
  if (session?.method === "OIDC" && session.onlyWorkspaceId) {
    const company = await enabledCompany(session.onlyWorkspaceId);
    // A provider that cannot be reached does not keep anybody signed in here.
    to = (company && (await leaveAddress(company).catch(() => null))) ?? to;
  }
  const headers = new Headers();
  for (const cookie of signedOut.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return Response.json({ to }, { headers });
});
