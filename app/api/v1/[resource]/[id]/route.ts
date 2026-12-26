import { serve } from "@/lib/api/http";

type Route = { params: Promise<{ resource: string; id: string }> };

export async function GET(request: Request, route: Route) {
  const { resource: name, id } = await route.params;
  return serve(request, name, async ({ caller, resource }) => ({ status: 200, body: await resource.read(caller.by, id) }));
}

/** Changes the fields that are sent and answers with the record. */
export async function PATCH(request: Request, route: Route) {
  const { resource: name, id } = await route.params;
  return serve(request, name, async ({ caller, resource, body }) => {
    await resource.change(caller.by, id, body);
    return { status: 200, body: await resource.read(caller.by, id) };
  });
}

export async function DELETE(request: Request, route: Route) {
  const { resource: name, id } = await route.params;
  return serve(request, name, async ({ caller, resource }) => {
    await resource.remove(caller.by, id);
    return { status: 200, body: { id, deleted: true } };
  });
}
