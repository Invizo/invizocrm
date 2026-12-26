/** What the inbox, the outbox and the rules know about a messaging provider. Nothing here names one. */
export type Channel = "WHATSAPP" | "SMS";

/** Why the provider did not take a message, in words the CRM can act on. */
export type ProblemKind =
  /** The API key is refused. */
  | "key"
  | "balance"
  /** The person stopped messages at the provider. Their consent is withdrawn here too. */
  | "stopped"
  /** WhatsApp's 24 hours are over, only a template can be sent. */
  | "window"
  /** The receiving number does not exist or cannot get this message. */
  | "number"
  /** The country is not switched on for this account. */
  | "country"
  /** The sending number or the messaging profile is not set up. */
  | "setup"
  /** Too many requests, an outage or no answer. The same message can be tried again. */
  | "busy"
  | "refused";

export type Problem = { kind: ProblemKind; code: string | null; text: string; retryAfterSeconds?: number };
export const canRetry = (problem: Problem) => problem.kind === "busy";

export type Outgoing = {
  channel: Channel;
  /** The outbox row. A second try with the same id is never delivered twice. */
  id: string;
  from: string;
  to: string;
} & ({ text: string } | { templateId: string; values: string[] });

export type DeliveryState = "queued" | "sent" | "failed" | "delivered" | "read";
const ORDER: DeliveryState[] = ["queued", "sent", "failed", "delivered", "read"];
/** Notices arrive in any order and more than once. A state never goes back: "sent" after "delivered" changes nothing. */
export const laterState = (now: DeliveryState, next: DeliveryState): DeliveryState =>
  ORDER.indexOf(next) > ORDER.indexOf(now) ? next : now;

export type Media = { url: string | null; id: string | null; contentType: string | null };

export type ChannelEvent = { eventId: string; at: Date } & (
  | {
      kind: "message";
      channel: Channel;
      providerId: string;
      /** The id at WhatsApp, which later edits and withdrawals point to. */
      outsideId: string | null;
      /** Null when the person hides their number on WhatsApp. `fromUserId` answers them then. */
      from: string | null;
      fromUserId: string | null;
      to: string;
      /** Null for a kind the CRM cannot show yet. The inbox then says what arrived instead of dropping it. */
      text: string | null;
      type: string;
      media: Media[];
      keyword: "STOP" | "START" | "HELP" | null;
    }
  | { kind: "changed"; channel: Channel; outsideId: string; text: string | null }
  | { kind: "state"; channel: Channel; providerId: string; state: DeliveryState; problem: Problem | null }
  | { kind: "ignored"; type: string }
);
