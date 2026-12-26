import { serve } from "@/lib/api/http";

type Route = { params: Promise<{ resource: string }> };

/** A page of records, for example /api/v1/leads?q=ana&page=2 */
export async function GET(request: Request, route: Route) {
  const { resource: name } = await route.params;
  return serve(request, name, async ({ caller, resource, url }) => ({ status: 200, body: await resource.list(caller.by, url) }));
}

/** Adds a record and answers with it. With an Idempotency-Key header a repeat adds nothing and gets the same answer. */
export async function POST(request: Request, route: Route) {
  const { resource: name } = await route.params;
  return serve(request, name, async ({ caller, resource, body }) => {
    const id = await resource.create(caller.by, body);
    return { status: 201, body: await resource.read(caller.by, id) };
  });
}
