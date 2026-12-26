/**
 * Public chat runtime: serves only the chat window API (`/api/support-widget/:key/:action`) with no CRM
 * cookie or session. It reuses the CRM's route handlers, so it behaves the same as the CRM server.
 */
import { createServer, type IncomingMessage } from "node:http";
import { GET, POST } from "@/app/api/support-widget/[key]/[action]/route";
import { settings } from "@/lib/settings/env";
import { MAX_ATTACHMENT_BYTES } from "@/lib/support/attachments";

const PORT = settings().CHAT_PORT;
const MAX_BODY_BYTES = MAX_ATTACHMENT_BYTES + 64 * 1024;
const ROUTE = /^\/api\/support-widget\/([^/]+)\/([^/?]+)$/;

async function toRequest(req: IncomingMessage, url: URL) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RangeError("body too large");
    chunks.push(chunk as Buffer);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    // The runtime never forwards cookies, so a CRM session cannot be used here.
    if (name !== "cookie" && typeof value === "string") headers.set(name, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const origin = req.headers.origin;
  const cors: Record<string, string> = origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        Vary: "Origin",
      }
    : {};
  if (url.pathname === "/health") return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
  const match = ROUTE.exec(url.pathname);
  if (!match || (req.method !== "GET" && req.method !== "POST"))
    return void res.writeHead(404, { ...cors, "content-type": "application/json" }).end('{"error":"Not found"}');
  const params = Promise.resolve({ key: decodeURIComponent(match[1]), action: match[2] });
  const request = await toRequest(req, url).catch(() => null);
  if (!request)
    return void res.writeHead(413, { ...cors, "content-type": "application/json" }).end('{"error":"Request too large"}');
  const response = await (req.method === "GET" ? GET : POST)(request, { params }).catch((error: unknown) => {
    console.error("[chat] handler failed", error);
    return new Response('{"error":"Server error"}', { status: 500, headers: { "content-type": "application/json" } });
  });
  const headers: Record<string, string> = { ...cors };
  response.headers.forEach((value, name) => (headers[name] = value));
  res.writeHead(response.status, headers).end(Buffer.from(await response.arrayBuffer()));
});

if (process.argv[1]?.endsWith("server.ts")) server.listen(PORT, () => console.log(`[chat] listening on :${PORT}`));
