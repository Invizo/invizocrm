import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import { addProvider, orderProviders, providerInput } from "@/lib/ai/providers";
import { api, readBody } from "@/lib/http/api";

export const POST = api(async ({ request, context }) => {
  requireSettings(context, "assistant");
  const input = await readBody(request, providerInput);
  return NextResponse.json({ id: await addProvider(context.workspaceId, input) }, { status: 201 });
});

/** The order in which providers are tried. */
export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "assistant");
  const { ids } = await readBody(request, z.object({ ids: z.array(z.string().min(1).max(64)).max(50) }));
  await orderProviders(context.workspaceId, ids);
  return NextResponse.json({ ok: true });
});
