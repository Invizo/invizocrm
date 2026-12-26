import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { setCapacity } from "@/lib/support/assignment";
import { capacitySchema } from "@/lib/support/settings-schema";

const Body = z.object({ userId: z.string().min(1).max(60), maxOpenChats: capacitySchema.nullable() });

/** A manager sets how many open chats one member is given automatically, across every website; null goes back to the role default. */
export async function PUT(req: NextRequest) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues.find((issue) => issue.path[0] === "maxOpenChats")?.message ?? "Invalid body" },
      { status: 400 },
    );
  const access = await requireSupportMember("manageTeam");
  if (access.error) return access.error;
  const saved = await setCapacity(access.workspaceId, parsed.data.userId, parsed.data.maxOpenChats);
  if (!saved) return NextResponse.json({ error: "That person is not on your team" }, { status: 400 });
  return NextResponse.json({ ok: true });
}
