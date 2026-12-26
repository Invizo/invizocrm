import { handleAuth } from "@/lib/auth/handle";
import { auth } from "@/lib/auth/server";
import { settings } from "@/lib/settings/env";

/** A minimal browser for the sign-in addresses: keeps cookies between calls. */
export class Browser {
  private cookies = new Map<string, string>();
  constructor(readonly address = "198.51.100.7") {}

  private async send(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
    const headers = {
      origin: settings().APP_URL,
      cookie: this.cookieHeader(),
      "x-forwarded-for": this.address,
      "user-agent": "Test browser",
    };
    const response = await handleAuth(
      new Request(`${settings().APP_URL}/api/auth${path}`, {
        method,
        headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split("; ");
      const split = pair.indexOf("=");
      const expired = attributes.some((attribute) => /^max-age=0$/i.test(attribute));
      if (expired) this.cookies.delete(pair.slice(0, split));
      else this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    return response;
  }

  async post(path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> | null }> {
    const response = await this.send("POST", path, body);
    const text = await response.text();
    return { status: response.status, data: text ? (JSON.parse(text) as Record<string, unknown> | null) : null };
  }

  /** Opens an address and returns where it leads. */
  async open(path: string): Promise<{ status: number; location: string }> {
    const response = await this.send("GET", path);
    return { status: response.status, location: response.headers.get("location") ?? "" };
  }

  cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async session() {
    return auth().api.getSession({ headers: new Headers({ cookie: this.cookieHeader() }) });
  }
}
