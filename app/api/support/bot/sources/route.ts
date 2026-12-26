import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readForm, readJson } from "@/lib/http/body";
import { OutboundUrlError } from "@/lib/security/outbound-url";
import { requireSupportAccess } from "@/lib/support/access";
import { enqueueUrlRead } from "@/lib/support-bot/queue";
import { createFileSource, createTextSource, MAX_FILE_BYTES, SourceError } from "@/lib/support-bot/sources";
import { createUrlSource } from "@/lib/support-bot/url-source";
import { getT } from "@/lib/i18n/server";

const jsonBody = z.discriminatedUnion("kind", [
  z.object({
    websiteId: z.number().int().positive(),
    kind: z.literal("TEXT"),
    title: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1),
  }),
  z.object({
    websiteId: z.number().int().positive(),
    kind: z.literal("URL"),
    url: z.string().trim().min(1).max(500),
    title: z.string().trim().max(120).optional(),
  }),
]);

export async function POST(req: NextRequest) {
  const isFile = (req.headers.get("content-type") ?? "").startsWith("multipart/form-data");
  const form = isFile ? await readForm(req, MAX_FILE_BYTES + 100_000).catch(() => null) : null;
  const json = isFile ? null : await readJson(req).catch(() => null);
  const websiteIdRaw = form ? Number(form.get("websiteId")) : (json as { websiteId?: unknown } | null)?.websiteId;
  const access = await requireSupportAccess(websiteIdRaw, "editBotSources");
  if (access.error) return access.error;

  try {
    if (form) {
      const file = form.get("file");
      if (!(file instanceof File))
        return NextResponse.json({ error: (await getT("supportAdmin"))("botApiChooseFile") }, { status: 400 });
      const source = await createFileSource(access.tenant, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
      return NextResponse.json({ id: source.id });
    }
    const body = jsonBody.safeParse(json);
    if (!body.success) return NextResponse.json({ error: body.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
    if (body.data.kind === "TEXT") return NextResponse.json({ id: (await createTextSource(access.tenant, body.data)).id });
    const source = await createUrlSource(access.tenant, body.data);
    await enqueueUrlRead({ ...access.tenant, sourceId: source.id }).catch(() => null);
    return NextResponse.json({ id: source.id });
  } catch (error) {
    if (error instanceof SourceError || error instanceof OutboundUrlError)
      return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
