import { ESCALATED_TAG, type SupportLevel } from "@/lib/support/permissions";

export type TopicRouting = Record<string, string[]>;

/** An agent who is online right now, with the open chats counted when the assignment is made. */
export type RoutedAgent = { id: string; level: SupportLevel; open: number; capacity: number; lastActiveAt: number };

export type RoutedConversation = { tags: readonly string[]; priority: "LOW" | "NORMAL" | "HIGH" | "URGENT" };

export type RoutingRules = {
  routing: TopicRouting;
  agentOnlyTags: readonly string[];
  /** Escalation narrows the pool to the chosen level. */
  levels?: readonly SupportLevel[];
};

/** Junior agents stay off high and urgent work, topics kept for agents and anything passed upward. */
export function isEligible(
  agent: Pick<RoutedAgent, "level">,
  conversation: RoutedConversation,
  rules: Pick<RoutingRules, "agentOnlyTags" | "levels">,
) {
  if (rules.levels && !rules.levels.includes(agent.level)) return false;
  if (agent.level !== "junior") return true;
  if (conversation.priority === "HIGH" || conversation.priority === "URGENT") return false;
  const closed = new Set([ESCALATED_TAG, ...rules.agentOnlyTags.map((tag) => tag.toLowerCase())]);
  return !conversation.tags.some((tag) => closed.has(tag.toLowerCase()));
}

function mostRoom(pool: RoutedAgent[]) {
  // Most free places, then idle longest; the id keeps the order stable when both are equal.
  return [...pool].sort(
    (a, b) => b.capacity - b.open - (a.capacity - a.open) || a.lastActiveAt - b.lastActiveAt || a.id.localeCompare(b.id),
  )[0];
}

/**
 * Picks from agents who are online, below capacity and eligible: the first tag with a routed team that has
 * someone free wins, then anyone free. Null means the shared queue.
 */
export function pickAssignee(
  rules: RoutingRules,
  conversation: RoutedConversation,
  online: readonly RoutedAgent[],
): string | null {
  const free = online.filter((agent) => agent.open < agent.capacity && isEligible(agent, conversation, rules));
  if (!free.length) return null;
  for (const tag of conversation.tags) {
    const team = rules.routing[tag.toLowerCase()];
    if (!team) continue;
    const pool = free.filter((agent) => team.includes(agent.id));
    if (pool.length) return mostRoom(pool).id;
  }
  return mostRoom(free).id;
}

/**
 * The agent of the property the conversation is about is asked first, then the people responsible for the website;
 * when none of them is free and eligible, everyone else is.
 */
export function pickForWebsite(
  rules: RoutingRules,
  conversation: RoutedConversation,
  online: readonly RoutedAgent[],
  responsible: readonly string[],
  propertyAgent: string | null = null,
): string | null {
  const own = propertyAgent
    ? pickAssignee(
        rules,
        conversation,
        online.filter((agent) => agent.id === propertyAgent),
      )
    : null;
  if (own) return own;
  if (!responsible.length) return pickAssignee(rules, conversation, online);
  return (
    pickAssignee(
      rules,
      conversation,
      online.filter((agent) => responsible.includes(agent.id)),
    ) ??
    pickAssignee(
      rules,
      conversation,
      online.filter((agent) => !responsible.includes(agent.id)),
    )
  );
}
