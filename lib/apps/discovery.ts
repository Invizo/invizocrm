import { appSignInOn, issuerAddress, mcpAddress, SCOPES } from "@/lib/apps/provider";
import { appAddress } from "@/lib/settings/address";

/** Who issues tokens for the address of AI apps: this installation itself, where its address allows it. */
export const authorizationServers = (): string[] => (appSignInOn() ? [issuerAddress()] : []);

/** The document that tells an app what this address is and who signs people in for it. */
export function resourceMetadata(): Response {
  const body = {
    resource: mcpAddress(),
    resource_name: "InvizoCRM",
    authorization_servers: authorizationServers(),
    scopes_supported: [SCOPES.read, SCOPES.change],
    bearer_methods_supported: ["header"],
    resource_documentation: appAddress("/developers/mcp"),
  };
  return Response.json(body, {
    headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}
