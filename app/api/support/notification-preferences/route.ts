import { NextResponse } from "next/server";
import { z } from "zod";
import { workspaceDb } from "@/lib/db";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";

const SELECT = { notifyInBrowser: true, notifyWithPreview: true, notifyByEmail: true } as const;
type Row = { notifyInBrowser: boolean; notifyWithPreview: boolean; notifyByEmail: boolean };

/** Email is on until a person turns it off; notices from the browser wait for that person's permission. */
const view = (row: Row | null) => ({
  browserNotifications: row?.notifyInBrowser ?? false,
  previews: row?.notifyWithPreview ?? false,
  email: row?.notifyByEmail ?? true,
});

const Body = z.object({
  browserNotifications: z.boolean().optional(),
  previews: z.boolean().optional(),
  email: z.boolean().optional(),
});

export async function GET() {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const row = await workspaceDb(access.workspaceId).supportAgentProfile.findUnique({
    where: { workspaceId_userId: { workspaceId: access.workspaceId, userId: access.userId } },
    select: SELECT,
  });
  return NextResponse.json(view(row));
}

export async function PUT(req: Request) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const body = Body.safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const { workspaceId, userId } = access;
  const choices = {
    notifyInBrowser: body.data.browserNotifications,
    notifyWithPreview: body.data.previews,
    notifyByEmail: body.data.email,
  };
  const row = await workspaceDb(workspaceId).supportAgentProfile.upsert({
    where: { workspaceId_userId: { workspaceId, userId } },
    create: { workspaceId, userId, ...choices },
    update: choices,
    select: SELECT,
  });
  return NextResponse.json(view(row));
}
