import type { CompanySignIn } from "@prisma/client";
import { createRemoteJWKSet, customFetch as joseFetch, jwtVerify } from "jose";
import * as oidc from "openid-client";
import { callbackAddress, mayUseHttp, oidcConfig, secretOf } from "@/lib/auth/company/config";
import type { Identity } from "@/lib/auth/company/arrive";
import { systemDb } from "@/lib/db";
import { ApiError, invalid } from "@/lib/http/errors";
import { outsideFetch } from "@/lib/security/outside";
import { settings } from "@/lib/settings/env";

const REMEMBER = 10 * 60_000;
const known = new Map<string, { version: string; until: number; config: oidc.Configuration }>();

export const providerProblem = (error: unknown) => {
  console.error("Company sign-in:", error instanceof Error ? `${error.name}: ${error.message}` : error);
  return new ApiError(502, "provider_failed", "The company sign-in did not answer as expected. Try again, or ask an admin.");
};

export async function connect(company: CompanySignIn): Promise<oidc.Configuration> {
  const version = `${company.updatedAt.getTime()}:${company.secret}`;
  const cached = known.get(company.workspaceId);
  if (cached && cached.version === version && cached.until > Date.now()) return cached.config;
  const wanted = oidcConfig.parse(company.config);
  const issuer = new URL(wanted.issuer);
  const secret = secretOf(company);
  const config = await oidc.discovery(issuer, wanted.clientId, undefined, secret ? oidc.ClientSecretPost(secret) : oidc.None(), {
    [oidc.customFetch]: outsideFetch as oidc.CustomFetch,
    timeout: 10,
    // Also checks the signature of tokens that came straight from the provider.
    execute: [oidc.enableNonRepudiationChecks, ...(mayUseHttp(issuer) ? [oidc.allowInsecureRequests] : [])],
  });
  known.set(company.workspaceId, { version, until: Date.now() + REMEMBER, config });
  return config;
}

/** For the "Test connection" button. The client secret is only used, and so only proven, at a real sign-in. */
export async function testProvider(company: CompanySignIn): Promise<void> {
  try {
    const found = (await connect(company)).serverMetadata();
    if (!found.authorization_endpoint || !found.token_endpoint) throw new Error("no sign-in address");
  } catch (error) {
    console.error("Company sign-in test:", error);
    throw invalid("No OpenID Connect provider answered at this address. Check it, without /.well-known at the end.", {
      "config.issuer": "No provider answered here.",
    });
  }
}

export type Pending = { workspaceId: string; verifier: string; state: string; nonce: string; next: string };

/** The address at the provider, and what must be remembered until the browser comes back. */
export async function begin(company: CompanySignIn, next: string): Promise<{ url: string; pending: Pending }> {
  const config = await connect(company);
  const pending = {
    workspaceId: company.workspaceId,
    verifier: oidc.randomPKCECodeVerifier(),
    state: oidc.randomState(),
    nonce: oidc.randomNonce(),
    next,
  };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: callbackAddress(),
    scope: [
      ...new Set(["openid", "email", "profile", ...oidcConfig.parse(company.config).scopes.split(/\s+/).filter(Boolean)]),
    ].join(" "),
    code_challenge: await oidc.calculatePKCECodeChallenge(pending.verifier),
    code_challenge_method: "S256",
    state: pending.state,
    nonce: pending.nonce,
  });
  return { url: url.href, pending };
}

export async function finish(
  company: CompanySignIn,
  query: string,
  pending: Pending,
): Promise<Identity & { session: string | null }> {
  const config = await connect(company);
  const tokens = await oidc.authorizationCodeGrant(config, new URL(`${callbackAddress()}${query}`), {
    pkceCodeVerifier: pending.verifier,
    expectedState: pending.state,
    expectedNonce: pending.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims()!;
  const { groupClaim, trustEmail } = oidcConfig.parse(company.config);
  let facts: Record<string, unknown> = { ...claims };
  if ((!facts.email || facts[groupClaim] === undefined) && config.serverMetadata().userinfo_endpoint)
    facts = { ...(await oidc.fetchUserInfo(config, tokens.access_token, claims.sub)), ...facts };
  const groups = facts[groupClaim];
  const name = [facts.name, [facts.given_name, facts.family_name].filter(Boolean).join(" "), facts.preferred_username].find(
    (value) => typeof value === "string" && value,
  );
  return {
    subject: claims.sub,
    email: typeof facts.email === "string" ? facts.email : null,
    emailVerified: facts.email_verified === undefined ? trustEmail : String(facts.email_verified) === "true",
    name: typeof name === "string" ? name : "",
    groups: (Array.isArray(groups) ? groups : [groups]).filter((group): group is string => typeof group === "string"),
    session: typeof claims.sid === "string" ? claims.sid : null,
  };
}

/** Sign-out that the provider reports. True when its message is genuine. */
export async function endedByProvider(company: CompanySignIn, logoutToken: string): Promise<void> {
  const config = await connect(company);
  const { jwks_uri: keys, issuer } = config.serverMetadata();
  if (!keys) throw new ApiError(400, "invalid", "Not a sign-out message.");
  const { payload } = await jwtVerify(logoutToken, createRemoteJWKSet(new URL(keys), { [joseFetch]: outsideFetch }), {
    issuer,
    audience: oidcConfig.parse(company.config).clientId,
    maxTokenAge: "5 minutes",
    requiredClaims: ["jti", "events"],
  }).catch(() => {
    throw new ApiError(400, "invalid", "Not a sign-out message.");
  });
  const events = payload.events as Record<string, unknown> | undefined;
  if (!events?.["http://schemas.openid.net/event/backchannel-logout"] || "nonce" in payload || (!payload.sub && !payload.sid))
    throw new ApiError(400, "invalid", "Not a sign-out message.");
  await systemDb().session.deleteMany({
    where: {
      onlyWorkspaceId: company.workspaceId,
      method: "OIDC",
      ...(payload.sub && { providerSubject: payload.sub }),
      ...(typeof payload.sid === "string" && { providerSession: payload.sid }),
    },
  });
}

/** Where the browser goes to end the session at the provider too, or null when it offers none. */
export async function leaveAddress(company: CompanySignIn): Promise<string | null> {
  const config = await connect(company);
  return config.serverMetadata().end_session_endpoint
    ? oidc.buildEndSessionUrl(config, { post_logout_redirect_uri: `${settings().APP_URL}/sign-in` }).href
    : null;
}
