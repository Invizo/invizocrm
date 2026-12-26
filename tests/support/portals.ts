/** Two made-up portals that answer like lib/portals/examples.ts expects. They remember all they were sent. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Kept = { body: Record<string, unknown>; price: string | null };
export type FakePortals = Awaited<ReturnType<typeof fakePortals>>;

export async function fakePortals() {
  const kept = { homes: new Map<string, Kept>(), places: new Map<string, Kept>() };
  /** Every body that came in, to look for what must not be there. */
  const received: string[] = [];
  const state = { down: false, signIn: true, refuse: null as string | null, calls: 0, stubborn: new Set<string>() };
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => (text += part));
    request.on("end", () => {
      state.calls += 1;
      received.push(text);
      const say = (status: number, body: unknown = {}) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (state.down) return say(503);
      const { pathname, searchParams } = new URL(request.url!, "http://localhost");
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      const parts = pathname.split("/").filter(Boolean);
      if (parts[0] === "homes") {
        if (!state.signIn || request.headers["x-api-key"] !== "key-1" || parts[2] !== "branch-7") return say(401);
        const ref = parts[4];
        if (request.method === "GET")
          return say(200, {
            listings: [...kept.homes].map(([reference, one]) => ({
              reference,
              price: one.price,
              url: `https://homes.example/${reference}`,
            })),
          });
        if (request.method === "DELETE") {
          if (!kept.homes.has(ref)) return say(404);
          if (!state.stubborn.has(ref)) kept.homes.delete(ref);
          return say(200);
        }
        if (state.refuse) return say(422, { message: state.refuse });
        kept.homes.set(ref, { body, price: String(body.price) });
        return say(200, { url: `https://homes.example/${ref}` });
      }
      if (pathname === "/places/token")
        return state.signIn && body.client === "agency" && body.secret === "secret-2" ? say(200, { token: "t-1" }) : say(401);
      if (request.headers.authorization !== "Bearer t-1") return say(401);
      if (parts[1] === "adverts" && request.method === "GET") {
        const all = [...kept.places];
        const page = Number(searchParams.get("page"));
        const items = all.slice((page - 1) * 2, page * 2);
        return say(200, {
          items: items.map(([externalId, one]) => ({
            externalId,
            value: one.price,
            link: `https://places.example/${externalId}`,
          })),
          next: all.length > page * 2 ? page + 1 : null,
        });
      }
      if (parts[3] === "state") return kept.places.delete(parts[2]) ? say(200) : say(410);
      const ref = String(body.externalId);
      kept.places.set(ref, { body, price: String((body.amount as { value: number }).value) });
      return say(201, { link: `https://places.example/${ref}` });
    });
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return {
    ...{ kept, received, state },
    homes: { address: `${base}/homes`, branch: "branch-7", key: "key-1" },
    places: { address: `${base}/places`, client: "agency", secret: "secret-2" },
    close: () => new Promise((done) => server.close(done)),
  };
}
