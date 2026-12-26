import {
  CAPABILITY_ROWS,
  SUPPORT_LEVELS,
  builtInPermissions,
  cleanOverrides,
  type BooleanPermission,
  type RoleOverrides,
  type SupportLevel,
  type SupportPermissions,
} from "@/lib/support/permissions";

export type TeamActor = { userId: string; permissions: Pick<SupportPermissions, "manageTeam"> };
/** `level` is null for someone who has no support access yet. */
export type TeamTarget = { userId: string; level: SupportLevel | null; isAdmin: boolean };
export type TeamAction = { kind: "level"; target: TeamTarget; nextLevel: unknown } | { kind: "remove"; target: TeamTarget };
export type TeamDecision = { ok: true } | { ok: false; status: 400 | 403; message: string };

const refuse = (status: 400 | 403, message: string) => ({ ok: false as const, status, message });

export const LEVEL_DESCRIPTIONS: Record<SupportLevel, string> = {
  manager: "Runs support: every conversation, settings, the chatbot, the chat window, websites and the team.",
  agent: "Handles every conversation, saved replies and help articles. Cannot change settings.",
  junior: "Replies to their own and unassigned conversations and passes the rest upward.",
};

/**
 * The one rule for the support team page, used by its routes and by the page to decide which actions a row gets.
 * From there a person of the workspace is given, moved between or taken out of the three levels, and never by themself.
 */
export function decideTeamAction(actor: TeamActor, action: TeamAction): TeamDecision {
  if (!actor.permissions.manageTeam) return refuse(403, "Your level cannot manage the support team");
  if (action.kind === "level" && !(SUPPORT_LEVELS as readonly unknown[]).includes(action.nextLevel))
    return refuse(400, "Choose Manager, Agent or Junior.");
  if (action.target.isAdmin) return refuse(403, "Admins of the workspace always have full access to support.");
  if (action.target.userId === actor.userId)
    return refuse(
      400,
      action.kind === "remove"
        ? "You cannot remove yourself. Another manager or an admin must do it."
        : "You cannot change your own level. Another manager or an admin must do it.",
    );
  return { ok: true };
}

export type RoleEditor = { isAdmin: boolean; permissions: SupportPermissions };
export type RoleEditDecision =
  { ok: true; levels: SupportLevel[]; overrides: RoleOverrides } | { ok: false; status: 400 | 403; message: string };

const CAPABILITY_LABELS = new Map(CAPABILITY_ROWS.map((row) => [row.key as string, row.label]));

/** The columns this member may change. The Manager column is for admins only, so a manager cannot widen their own level. */
export function editableLevels(editor: RoleEditor): SupportLevel[] {
  if (!editor.permissions.manageTeam) return [];
  return editor.isAdmin ? ["junior", "agent", "manager"] : ["junior", "agent"];
}

/** Passing work up is not a privilege, so anyone who edits levels may switch it on. */
export function canGrant(editor: RoleEditor, key: BooleanPermission) {
  return editor.isAdmin || key === "escalate" || editor.permissions[key];
}

/**
 * Judges a save of the capability table. `next` holds, per level sent, every capability that should be on or off;
 * a capability left out goes back to the built-in value, so an empty level is a reset. Levels not sent are untouched.
 */
export function decideRoleEdit(editor: RoleEditor, current: RoleOverrides, next: unknown): RoleEditDecision {
  const allowed = editableLevels(editor);
  if (!allowed.length) return refuse(403, "Your level cannot manage the support team");
  if (!next || typeof next !== "object" || Array.isArray(next)) return refuse(400, "Send the capabilities per level.");
  const levels = Object.keys(next);
  if (!levels.length) return refuse(400, "Send the capabilities per level.");
  for (const level of levels) {
    if (!(SUPPORT_LEVELS as readonly string[]).includes(level)) return refuse(400, `Unknown level: ${level}`);
    if (!allowed.includes(level as SupportLevel)) return refuse(403, "Only an admin can change the Manager level.");
    const wanted = (next as Record<string, unknown>)[level];
    if (!wanted || typeof wanted !== "object" || Array.isArray(wanted)) return refuse(400, "Send the capabilities per level.");
    const builtIn = builtInPermissions(level as SupportLevel);
    for (const [key, value] of Object.entries(wanted)) {
      if (!CAPABILITY_LABELS.has(key) || key === "replyOwn") return refuse(400, `Unknown capability: ${key}`);
      if (typeof value !== "boolean") return refuse(400, `Send true or false for ${key}.`);
    }
    for (const row of CAPABILITY_ROWS) {
      if (row.key === "replyOwn") continue;
      const now = current[level as SupportLevel]?.[row.key] ?? builtIn[row.key];
      // A capability left out goes back to built-in, which can switch it on just like ticking it.
      const after = (wanted as Record<string, boolean>)[row.key] ?? builtIn[row.key];
      // Leaving on what is already on is fine; switching on what the editor lacks would widen a level past their own.
      if (after && !now && !canGrant(editor, row.key))
        return refuse(403, `Your own level does not have this capability, so you cannot give it: ${row.label}`);
    }
  }
  return { ok: true, levels: levels as SupportLevel[], overrides: cleanOverrides(next) };
}
