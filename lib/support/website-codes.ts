// Server only: the code each website puts in front of its conversation numbers.
import { Prisma } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import { WEBSITE_CODE, WEBSITE_CODE_HELP, suggestCode } from "@/lib/support/reference";
import type { Tenant } from "@/lib/support/tenant";

export class WebsiteCodeError extends Error {
  constructor(
    readonly code: "invalid" | "taken" | "fixed",
    message: string,
  ) {
    super(message);
    this.name = "WebsiteCodeError";
  }
}

const isTaken = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/** Every website of the workspace with its code, giving one to any that has none. */
export async function websiteCodes(workspaceId: string): Promise<Map<number, string>> {
  const db = workspaceDb(workspaceId);
  for (let attempt = 0; ; attempt += 1) {
    const websites = await db.website.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, supportCode: true },
    });
    const taken = new Set(websites.flatMap((website) => (website.supportCode ? [website.supportCode] : [])));
    const codes = new Map<number, string>();
    try {
      for (const website of websites) {
        let code = website.supportCode;
        if (!code) {
          code = suggestCode(website.name, taken);
          taken.add(code);
          // Only a still empty code is filled, so two requests at once cannot swap one already handed out.
          const { count } = await db.website.updateMany({
            where: { id: website.id, supportCode: null },
            data: { supportCode: code },
          });
          if (!count)
            code =
              (await db.website.findUnique({ where: { id: website.id }, select: { supportCode: true } }))?.supportCode ?? code;
        }
        codes.set(website.id, code);
      }
      return codes;
    } catch (error) {
      // Another request took the same suggestion first: read again and suggest from what is there now.
      if (!isTaken(error) || attempt >= 3) throw error;
    }
  }
}

export async function websiteCode(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const row = await db.website.findFirst({
    where: { id: tenant.websiteId, workspaceId: tenant.workspaceId },
    select: { supportCode: true },
  });
  return row?.supportCode ?? (await websiteCodes(tenant.workspaceId)).get(tenant.websiteId) ?? null;
}

/** A code may be chosen until the first conversation: after that visitors have been quoting it. */
export async function codeIsFixed(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  return (await db.supportTicket.count({ where: { workspaceId: tenant.workspaceId, websiteId: tenant.websiteId }, take: 1 })) > 0;
}

export async function setWebsiteCode(tenant: Tenant, input: string) {
  const db = workspaceDb(tenant.workspaceId);
  const code = input.trim().toUpperCase();
  if (!WEBSITE_CODE.test(code)) throw new WebsiteCodeError("invalid", WEBSITE_CODE_HELP);
  if ((await websiteCode(tenant)) === code) return code;
  if (await codeIsFixed(tenant)) throw new WebsiteCodeError("fixed", "The code is fixed once the website has a conversation.");
  try {
    await db.website.updateMany({
      where: { id: tenant.websiteId, workspaceId: tenant.workspaceId },
      data: { supportCode: code },
    });
  } catch (error) {
    if (isTaken(error)) throw new WebsiteCodeError("taken", `Another website already uses ${code}.`);
    throw error;
  }
  return code;
}
