import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { CrmContext } from "@/lib/access/context";
import { createKey, saveAppAccess } from "@/lib/apps/connections";
import { answerApp, mcpAddress } from "@/lib/apps/http";

/** A request to the address of AI apps, answered in this process as the route would answer it. */
export const askApps = (init: RequestInit & { key?: string } = {}): Promise<Response> => {
  const headers = new Headers(init.headers);
  if (init.key) headers.set("Authorization", `Bearer ${init.key}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (!headers.has("Accept")) headers.set("Accept", "application/json, text/event-stream");
  return answerApp(new Request(mcpAddress(), { method: "POST", ...init, headers }));
};

/** The official client, connected with a key. */
export async function appClient(key: string, name = "Test app"): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpAddress()), {
    fetch: (url, init) => answerApp(new Request(url, init)),
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  });
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(transport);
  return client;
}

export type Told = { ok: boolean; text: string; data: Record<string, unknown> };

/** Calls one function and reads its answer. */
export async function tell(client: Client, name: string, input: Record<string, unknown> = {}): Promise<Told> {
  const result = await client.callTool({ name, arguments: input });
  const text = (result.content as { type: string; text?: string }[]).map((part) => part.text ?? "").join("");
  const ok = !result.isError;
  return { ok, text, data: ok ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** Allows AI apps in a workspace and gives a person a connected client. */
export async function connect(admin: CrmContext, person: CrmContext, options: { mayChange?: boolean; name?: string } = {}) {
  await saveAppAccess(admin, { allowed: true, roleIds: [] });
  const { id, key } = await createKey(person, {
    name: options.name ?? "Test app",
    days: 7,
    mayChange: options.mayChange ?? false,
  });
  return { id, key, client: await appClient(key, options.name) };
}
