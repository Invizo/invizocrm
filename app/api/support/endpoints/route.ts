import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { endpointAccess, endpointErrorResponse } from "@/lib/support/endpoint-access";
import { createEndpoint, createEndpointSchema, listEndpoints } from "@/lib/support/event-endpoints";

/** The workspace's Slack connections. Addresses are never returned. Webhooks are managed under Developers, API. */
export async function GET() {
  const access = await endpointAccess();
  if (access.error) return access.error;
  const endpoints = (await listEndpoints(access.workspaceId)).filter((endpoint) => endpoint.kind === "slack");
  return NextResponse.json({ endpoints }, { headers: { "Cache-Control": "no-store" } });
}

/** Adds a Slack connection. */
export async function POST(req: NextRequest) {
  const parsed = createEndpointSchema.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body", field: parsed.error.issues[0]?.path[0] },
      { status: 400 },
    );
  const access = await endpointAccess();
  if (access.error) return access.error;
  if (parsed.data.kind !== "slack")
    return NextResponse.json({ error: "Webhooks are set up under Developers, API." }, { status: 403 });
  try {
    return NextResponse.json(await createEndpoint(access.workspaceId, parsed.data, undefined, access.userId), {
      status: 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return endpointErrorResponse(error);
  }
}
