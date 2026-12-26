export type MacroContext = { visitorName?: string | null; agentName?: string | null };

const PLACEHOLDERS: Record<string, { key: keyof MacroContext; fallback: string }> = {
  contact_name: { key: "visitorName", fallback: "[visitor name]" },
  agent_name: { key: "agentName", fallback: "[your name]" },
};

/** Fills {{contact_name}} and {{agent_name}}. A value that is not known stays visible in brackets so the agent fixes it before sending. */
export function expandMacro(body: string, context: MacroContext) {
  const missing: string[] = [];
  const text = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, rawName: string) => {
    const def = PLACEHOLDERS[rawName.toLowerCase()];
    if (!def) return whole;
    const value = context[def.key]?.trim();
    if (value) return value;
    missing.push(rawName.toLowerCase());
    return def.fallback;
  });
  return { text, missing };
}

/** A fallback from a saved reply that is still in the text, or null. */
export function findUnfilled(text: string) {
  const lower = text.toLowerCase();
  return Object.values(PLACEHOLDERS).find((def) => lower.includes(def.fallback))?.fallback ?? null;
}
