import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { chooseListingWebsite } from "@/lib/support/listing-chat";
import { WebsiteError, createWebsite, newWebsiteSchema } from "@/lib/support/websites";

/** Adds a website: its own chat window, chatbot, help center and hours. */
export async function POST(req: NextRequest) {
  const access = await requireSupportMember("manageWebsites");
  if (access.error) return access.error;
  const parsed = newWebsiteSchema.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body", field: parsed.error.issues[0]?.path[0] ?? null },
      { status: 400 },
    );
  try {
    return NextResponse.json({ website: await createWebsite(access.workspaceId, parsed.data) }, { status: 201 });
  } catch (error) {
    if (error instanceof WebsiteError) return NextResponse.json({ error: error.message, field: "name" }, { status: 409 });
    throw error;
  }
}

const listingChoice = z.object({ listingWebsiteId: z.number().int().positive().nullable() });

/** Which website's chat the public listing pages show. */
export async function PATCH(req: NextRequest) {
  const access = await requireSupportMember("manageWebsites");
  if (access.error) return access.error;
  const parsed = listingChoice.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a website from the list." }, { status: 400 });
  try {
    await chooseListingWebsite(access.workspaceId, parsed.data.listingWebsiteId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof WebsiteError)
      return NextResponse.json({ error: error.message, field: "listingWebsiteId" }, { status: 409 });
    throw error;
  }
}
