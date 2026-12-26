import type { Problem, ProblemKind } from "@/lib/channels/types";

/** Codes from Telnyx's list of messaging errors. A closed WhatsApp window has two codes of its own. */
const BY_CODE: Record<string, ProblemKind> = {
  "10009": "key",
  "10011": "busy",
  "10036": "busy",
  "20100": "balance",
  "40046": "window",
  "40335": "window",
  "40309": "country",
  "40331": "country",
  "40310": "number",
};
const BY_STATUS: Record<number, ProblemKind> = { 401: "key", 402: "balance", 408: "busy", 429: "busy" };

export type TelnyxError = { code?: string | number | null; title?: string | null; detail?: string | null };

/** `status` is the HTTP status, or null for an error inside a delivery notice. */
export function problemFrom(error: TelnyxError | undefined, status: number | null, retryAfter?: string | null): Problem {
  const code = error?.code == null ? null : String(error.code);
  // Only the title is kept. The detail can repeat what was sent, and this text is stored and shown.
  const text = error?.title?.slice(0, 200) || (status ? `HTTP ${status}` : "No reason given");
  const seconds = Number(retryAfter);
  const kind = ((): ProblemKind => {
    if (status !== null && status >= 500) return "busy";
    // Telnyx uses this code for a STOP and for a number without a messaging profile, so the words decide.
    if (code === "40300") return /profile/i.test(`${error?.title} ${error?.detail}`) ? "setup" : "stopped";
    if (code === "10004") return "setup";
    return (code && BY_CODE[code]) || (status !== null && BY_STATUS[status]) || "refused";
  })();
  return {
    kind,
    code,
    text,
    ...(kind === "busy" && retryAfter && seconds > 0 ? { retryAfterSeconds: Math.min(seconds, 3600) } : {}),
  };
}
