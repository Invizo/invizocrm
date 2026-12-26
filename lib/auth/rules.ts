import type { SignInRules } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { MAX_PASSWORD, MIN_PASSWORD, type PasswordRules } from "@/lib/auth/password";
import { systemDb, workspaceTx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { invalid } from "@/lib/http/errors";
import { inRanges, parseRange } from "@/lib/security/addresses";

export type Rules = Omit<SignInRules, "workspaceId" | "updatedAt">;

export const DEFAULT_RULES: Rules = {
  requireTwoStep: false,
  twoStepByApp: true,
  twoStepByEmail: true,
  passwordLength: MIN_PASSWORD,
  passwordLetters: 0,
  passwordDigits: 0,
  passwordBothCases: false,
  recovery: "EVERYONE",
  sessionHours: null,
  idleHours: null,
  oneSession: false,
  allowedAddresses: [],
  anywhereIds: [],
};

const hours = z.number().int().min(1).max(720).nullable();
export const rulesInput = z
  .object({
    requireTwoStep: z.boolean(),
    twoStepByApp: z.boolean(),
    twoStepByEmail: z.boolean(),
    passwordLength: z.number().int().min(MIN_PASSWORD, `Not below ${MIN_PASSWORD}.`).max(64),
    passwordLetters: z.number().int().min(0).max(20),
    passwordDigits: z.number().int().min(0).max(20),
    passwordBothCases: z.boolean(),
    recovery: z.enum(["EVERYONE", "NOT_ADMINS", "NOBODY"]),
    sessionHours: hours,
    idleHours: hours,
    oneSession: z.boolean(),
    allowedAddresses: z
      .array(
        z
          .string()
          .trim()
          .refine((value) => parseRange(value) !== null, "Not an address or range."),
      )
      .max(100),
    anywhereIds: z.array(z.string()).max(500),
  })
  .refine((rules) => rules.twoStepByApp || rules.twoStepByEmail, { path: ["twoStepByApp"], message: "Allow at least one way." })
  .refine((rules) => rules.passwordLetters + rules.passwordDigits <= MAX_PASSWORD, {
    path: ["passwordLetters"],
    message: "Too many.",
  });

export const rulesOf = (saved: Rules | null | undefined): Rules => saved ?? DEFAULT_RULES;

export const mayComeFrom = (
  rules: Pick<Rules, "allowedAddresses" | "anywhereIds">,
  userId: string,
  address: string | null,
): boolean =>
  rules.allowedAddresses.length === 0 || rules.anywhereIds.includes(userId) || inRanges(address, rules.allowedAddresses);

export async function saveRules(
  by: Pick<CrmContext, "workspaceId" | "actor" | "user">,
  input: Rules,
  address: string | null,
): Promise<void> {
  if (!mayComeFrom(input, by.user.id, address)) {
    const text =
      `Your own address ${address ?? ""} is not in this list, so you would lock yourself out. Add it or name yourself below.`.replace(
        "  ",
        " ",
      );
    throw invalid(text, { allowedAddresses: text });
  }
  await workspaceTx(by.workspaceId, async (tx) => {
    const people = await tx.membership.count({ where: { userId: { in: input.anywhereIds } } });
    if (people !== new Set(input.anywhereIds).size) throw invalid("One of these people is not in the workspace.");
    const before = rulesOf(await tx.signInRules.findUnique({ where: { workspaceId: by.workspaceId } }));
    const changes = diff(before, input);
    if (Object.keys(changes).length === 0) return;
    await tx.signInRules.upsert({
      where: { workspaceId: by.workspaceId },
      create: { workspaceId: by.workspaceId, ...input },
      update: input,
    });
    await recordChange(
      tx,
      by.workspaceId,
      by.actor,
      "settings",
      { type: "sign_in", id: by.workspaceId, label: "Sign-in" },
      changes,
    );
  });
}

/** The strictest rules of all workspaces a person is in, because they have one password for all of them. */
export async function rulesForUser(
  userId: string,
): Promise<PasswordRules & Pick<Rules, "twoStepByApp" | "twoStepByEmail" | "oneSession"> & { mayRecover: boolean }> {
  const members = await systemDb().membership.findMany({
    where: { userId, deactivatedAt: null },
    include: { workspace: { include: { signInRules: true } } },
  });
  const all = members.map((member) => ({ kind: member.kind, rules: rulesOf(member.workspace.signInRules) }));
  const most = (read: (rules: Rules) => number) => Math.max(0, ...all.map(({ rules }) => read(rules)));
  return {
    passwordLength: most((rules) => rules.passwordLength),
    passwordLetters: most((rules) => rules.passwordLetters),
    passwordDigits: most((rules) => rules.passwordDigits),
    passwordBothCases: all.some(({ rules }) => rules.passwordBothCases),
    twoStepByApp: all.every(({ rules }) => rules.twoStepByApp),
    twoStepByEmail: all.every(({ rules }) => rules.twoStepByEmail),
    oneSession: all.some(({ rules }) => rules.oneSession),
    mayRecover: all.every(
      ({ kind, rules }) => rules.recovery === "EVERYONE" || (rules.recovery === "NOT_ADMINS" && kind !== "ADMIN"),
    ),
  };
}
