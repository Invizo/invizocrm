import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";

/** A small OpenID Connect provider for tests. `allow` stands for the person pressing "Allow" on its page. */
export class Provider {
  issuer = "";
  readonly clientId = "invizo";
  readonly secret = "provider secret";
  private server?: Server;
  private key?: CryptoKey;
  private codes = new Map<string, { claims: JWTPayload; challenge: string }>();

  async start(): Promise<void> {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    this.key = privateKey;
    const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: "one", alg: "RS256", use: "sig" }] };
    this.server = createServer(async (request, response) => {
      const json = (status: number, body: unknown) =>
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (request.url === "/.well-known/openid-configuration")
        return json(200, {
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: `${this.issuer}/token`,
          jwks_uri: `${this.issuer}/keys`,
          end_session_endpoint: `${this.issuer}/leave`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        });
      if (request.url === "/keys") return json(200, keys);
      if (request.url !== "/token") return json(404, {});
      let text = "";
      for await (const part of request) text += part;
      const form = new URLSearchParams(text);
      const known = this.codes.get(form.get("code") ?? "");
      this.codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (!known || known.challenge !== challenge || form.get("client_secret") !== this.secret)
        return json(400, { error: "invalid_grant" });
      json(200, { access_token: randomUUID(), token_type: "Bearer", expires_in: 60, id_token: await this.sign(known.claims) });
    });
    await new Promise<void>((done) => this.server!.listen(0, "localhost", done));
    this.issuer = `http://localhost:${(this.server.address() as AddressInfo).port}`;
  }

  sign(claims: JWTPayload, audience = this.clientId): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "one" })
      .setIssuer(this.issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(this.key!);
  }

  /** The way back to the app after the person agreed. */
  allow(address: string, claims: JWTPayload): string {
    const query = new URL(address).searchParams;
    const code = randomUUID();
    this.codes.set(code, { claims: { nonce: query.get("nonce"), ...claims }, challenge: query.get("code_challenge")! });
    return `/company/callback?${new URLSearchParams({ code, state: query.get("state")! })}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((done) => this.server?.close(done));
  }
}
