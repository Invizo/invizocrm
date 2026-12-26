import { enabledCompany } from "@/lib/auth/company/config";
import { endedByProvider } from "@/lib/auth/company/oidc";
import { ApiError, errorResponse } from "@/lib/http/api";
import { capped, MAX_PUBLIC_JSON_BYTES } from "@/lib/http/body";
import { limitUse } from "@/lib/security/rate-limit";

/** OpenID Connect back-channel sign-out. Called by the provider's server; its signed message is the proof. */
export async function POST(request: Request, route: { params: Promise<{ workspaceId: string }> }): Promise<Response> {
  try {
    const { workspaceId } = await route.params;
    await limitUse(`company-sign-out:${workspaceId}`, 300, 60);
    const company = await enabledCompany(workspaceId);
    const token = new URLSearchParams((await capped(request, MAX_PUBLIC_JSON_BYTES).text()).slice(0, 20_000)).get("logout_token");
    if (company?.method !== "OIDC" || !token) throw new ApiError(400, "invalid", "Not a sign-out message.");
    await endedByProvider(company, token);
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
