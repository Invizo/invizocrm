/**
 * The visitor's answer to "Shall I go ahead?". A waiting run is taken once, by
 * the conversation it was asked in, within ten minutes; anything else runs nothing.
 */
import { carryOut } from "@/lib/assistant/tools";
import { workspaceDb } from "@/lib/db";
import { ChatError } from "@/lib/support/chat";
import { CONFIRM_DECLINED, CONFIRM_FAILED, CONFIRM_GONE } from "@/lib/support/widget-strings";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { appendMessage } from "@/lib/support/tickets";
import { verifiedVisitor } from "@/lib/support-bot/actions/identity";
import { claimWaitingRun, finishRun, runQuestion, runValues } from "@/lib/support-bot/actions/runs";
import { noteRun, runCustomAction } from "@/lib/support-bot/actions/step";
import { runBotTurn, type BotTurnDeps } from "@/lib/support-bot/runtime";
import { spokenLanguage, wordAct, type Extras } from "@/lib/support-bot/wording";

const OWN = ["book_viewing", "request_callback", "book_valuation", "move_valuation", "cancel_valuation"];

export type ConfirmResult = { status: "done" | "failed" | "declined" | "gone" };

export async function answerConfirm(
  tenant: Tenant,
  visitorKey: string,
  input: {
    ticketId: string;
    runId: string;
    yes: boolean;
    /** Their yes or no is already in the conversation. */ typed?: boolean;
  },
  deps: BotTurnDeps = {},
): Promise<ConfirmResult> {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: input.ticketId, visitorKey, ...tenantWhere(tenant) },
    select: { id: true, tags: true },
  });
  if (!ticket) throw new ChatError("not_found", "Conversation not found");
  const say = (body: string, extras: Extras = {}) =>
    appendMessage(tenant, ticket.id, { authorType: "SYSTEM", body, attachments: { auto: true, ...extras } });

  const run = await claimWaitingRun(tenant, ticket.id, input.runId, input.yes ? "yes" : "no");
  if (!run) {
    await say(CONFIRM_GONE);
    return { status: "gone" };
  }
  const name = run.action?.name ?? run.actionKey;
  // What the visitor pressed is part of the conversation, so the team reads it where it happened.
  if (!input.typed) await appendMessage(tenant, ticket.id, { authorType: "VISITOR", body: input.yes ? "Yes" : "No" });
  // A viewing, a valuation visit or a call back belongs to this conversation. The other actions are the workspace's own and need a signed-in visitor.
  const own = !run.actionId && OWN.includes(run.actionKey);
  if (!input.yes) {
    if (!own) await noteRun(tenant, ticket.id, { runId: run.id, key: run.actionKey, name, status: "declined" });
    await say(CONFIRM_DECLINED);
    return { status: "declined" };
  }

  if (own) {
    const talk = { ...tenant, channel: "chat" as const, ticketId: ticket.id, visitorKey };
    const values = Object.fromEntries(Object.entries(runValues(run.arguments)).map(([key, value]) => [key, String(value)]));
    const agreed = { consentText: runQuestion(run.arguments) ?? name, requestKey: run.id };
    const done = await carryOut(talk, { key: run.actionKey, values }, agreed).catch((error: unknown) => {
      console.error(`[support-bot] ${run.actionKey} failed`, error instanceof Error ? error.message : error);
      return { ok: false, act: { kind: "failed" as const }, times: undefined };
    });
    await finishRun(tenant, run.id, { ok: done.ok, ...(!done.ok && { error: "Not possible when the visitor confirmed" }) });
    const words = await wordAct(
      tenant.workspaceId,
      done.act,
      await spokenLanguage(tenant, ticket.id, deps.translation),
      deps.translation,
    );
    await say(words.text, { act: words.act, times: done.times });
    return { status: done.ok ? "done" : "failed" };
  }

  // Between the question and the yes the action or the visitor's standing may have changed.
  const visitor = await verifiedVisitor(tenant, ticket.id, visitorKey);
  const allowed = run.action?.enabled && run.action.kind === "WRITE";
  if (!visitor || !allowed || !run.action) {
    await finishRun(tenant, run.id, { ok: false, error: "No longer allowed when the visitor confirmed" });
    await say(CONFIRM_FAILED);
    return { status: "failed" };
  }
  const ran = await runCustomAction(
    tenant,
    { runId: run.id, action: run.action, values: runValues(run.arguments), ticketId: ticket.id, visitor },
    deps.actionCall,
  );
  const reply = await runBotTurn(
    tenant,
    { visitorKey, ticketId: ticket.id, question: runQuestion(run.arguments) ?? name, tags: ticket.tags, given: [ran.passage] },
    deps,
  ).catch(() => null);
  // The model may not manage an answer from the result; the visitor is told the outcome either way.
  if (reply?.kind !== "answer") await say(ran.ok ? `Done: ${name}.` : CONFIRM_FAILED);
  return { status: ran.ok ? "done" : "failed" };
}
