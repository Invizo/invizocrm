import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { endpointAccess, endpointErrorResponse, slackEndpoint } from "@/lib/support/endpoint-access";
import { deleteEndpoint, updateEndpoint, updateEndpointSchema } from "@/lib/support/event-endpoints";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const parsed = updateEndpointSchema.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body", field: parsed.error.issues[0]?.path[0] },
      { status: 400 },
    );
  const access = await endpointAccess();
  if (access.error) return access.error;
  try {
    const { id } = await slackEndpoint(access.workspaceId, (await params).id);
    return NextResponse.json({ endpoint: await updateEndpoint(access.workspaceId, id, parsed.data) });
  } catch (error) {
    return endpointErrorResponse(error);
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const access = await endpointAccess();
  if (access.error) return access.error;
  try {
    await deleteEndpoint(access.workspaceId, (await slackEndpoint(access.workspaceId, (await params).id)).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return endpointErrorResponse(error);
  }
}
