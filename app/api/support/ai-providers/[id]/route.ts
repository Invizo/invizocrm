import { NextResponse } from "next/server";
import { requireSettings } from "@/lib/access/require";
import { changeProvider, providerInput, removeProvider } from "@/lib/ai/providers";
import { api, readBody } from "@/lib/http/api";

type Params = { id: string };

export const PATCH = api<Params>(async ({ request, context, params }) => {
  requireSettings(context, "assistant");
  await changeProvider(context.workspaceId, params.id, await readBody(request, providerInput));
  return NextResponse.json({ ok: true });
});

export const DELETE = api<Params>(async ({ context, params }) => {
  requireSettings(context, "assistant");
  await removeProvider(context.workspaceId, params.id);
  return NextResponse.json({ ok: true });
});
