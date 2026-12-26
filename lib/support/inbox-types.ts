import type { PropertyCard } from "@/lib/properties/cards";
import type { InboxView } from "@/lib/support/views";
import type { ResolutionState, TargetState } from "@/lib/support/targets";
import type { OutboxStatus } from "@prisma/client";
import type { LineState } from "@/lib/channels/reply";
import type { SummaryView } from "@/lib/support-bot/assist";

export type InboxChannel = "CHAT" | "WHATSAPP" | "SMS";

export type InboxRow = {
  id: string;
  /** Numbers restart per website, so a row always shows both. */
  /** Where they write: the chat on the website, WhatsApp or text messages. */
  channel: InboxChannel;
  website: string;
  websiteArchived: boolean;
  number: number;
  /** The website code and number, as quoted to people. */
  reference: string;
  subject: string;
  visitorLabel: string;
  status: "OPEN" | "PENDING" | "SOLVED";
  preview: string;
  when: string;
  unread: boolean;
  /** Visitor messages since this member last opened it; 0 when it is unread for another reason. */
  unreadMessages: number;
  websiteId: number;
  starred: boolean;
  assigned: "me" | "other" | null;
  target: { state: TargetState; label: string } | null;
  /** How long until a snoozed conversation returns ("3 h"); null when it is not snoozed. */
  snoozed: string | null;
};

/** Whether summaries and drafts can be asked for. The API enforces the same. */
export type InboxAi = {
  /** The workspace has at least one AI provider. */
  provider: boolean;
  /** The workspace allowed sending conversation text to it. */
  consent: boolean;
};

/** Members a manager can hand conversations to in bulk. */
export type InboxTeammate = { id: string; name: string };

export type InboxMessage = {
  id: string;
  authorType: "VISITOR" | "AGENT" | "NOTE" | "SYSTEM";
  authorName: string;
  /** The teammate who wrote it, for their picture; null for visitors, the bot and the system. */
  authorUserId: string | null;
  body: string;
  time: string;
  files: { name: string; href: string }[];
  /** Homes sent as cards, as the visitor sees them now. */
  homes: PropertyCard[];
  /** Set on a note that replies in a thread; the id of the note that opened it. */
  threadId: string | null;
  /** When it was written, ISO; only needed to tell how long a translation has waited. */
  at: string;
  /** What became of it on the way to the phone. Null for the chat on the website. */
  delivery: { state: OutboxStatus; reason: string | null } | null;
  /** The client changed or withdrew it on their phone. */
  changed: "edited" | "withdrawn" | null;
  /** `body` is the team's side. Null for a message shown as written. */
  translation: InboxTranslation | null;
};

export type InboxTranslation =
  /** `other` is what the visitor wrote or received, in `language`. */
  | { state: "translated"; direction: "in" | "out"; language: string; other: string }
  | { state: "pending" }
  | { state: "failed"; reason: string }
  /** Written before translation was on; a teammate may ask for it. */
  | { state: "available" };

/** Present when the website translates. */
export type InboxConversationTranslation = {
  /** False while no provider is configured or the workspace has not allowed AI use. */
  ready: boolean;
  off: boolean;
  visitorLanguage: string | null;
  teamLanguage: string;
  /** The language replies are translated into; null when they go out as written. */
  replyTo: string | null;
  review: boolean;
};

/** The website a conversation belongs to: its saved replies, targets, hours and help center apply. */
export type InboxWebsite = { id: number; name: string; archived: boolean; responsible: string[] };

/** One entry of the inbox website filter. */
export type InboxWebsiteOption = { id: number; name: string; archived: boolean };

export type InboxDetail = {
  id: string;
  /** Every request about this conversation carries its own website's id. */
  websiteId: number;
  website: InboxWebsite;
  number: number;
  reference: string;
  subject: string;
  /** The subject as the visitor wrote it, when `subject` is a translation. */
  originalSubject: string | null;
  translation: InboxConversationTranslation | null;
  status: "OPEN" | "PENDING" | "SOLVED";
  priority: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  assigned: "me" | "other" | null;
  /** Who holds the conversation, when it is someone else. */
  assigneeName: string | null;
  assigneeId: string | null;
  /** WhatsApp or text messages: the own number, and whether a reply can go out now. Null for the chat on the website. */
  line: (LineState & { gap: { from: string; to: string } | null }) | null;
  /** The same person's latest conversation on each other channel. */
  elsewhere: { id: string; channel: InboxChannel; reference: string }[];
  /** How a reply reaches the visitor. `email` is null when they left none; `sent` tells what became of the email about replies they missed. */
  reach: { here: boolean; email: string | null; sent: "WAITING" | "SENT" | "FAILED" | null };
  /** What this member's role allows on this conversation; the API enforces the same rules. */
  access: {
    canClose: boolean;
    canAssignOthers: boolean;
    canEscalate: boolean;
  };
  starred: boolean;
  /** Members responsible for the conversation's website come first. */
  teammates: { id: string; name: string; responsible: boolean }[];
  visitorLabel: string;
  /** For {{contact_name}} in saved replies; null when the visitor gave no name. */
  requesterName: string | null;
  requesterEmail: string | null;
  requesterPhone: string | null;
  /** The page they were on when they wrote. */
  page: string | null;
  propertyId: string | null;
  /** The linked contact, or else the lead. What is known about them is asked for separately. */
  personId: string | null;
  tags: string[];
  /** The chat flow this conversation went through, with what the visitor chose and answered. */
  flow: { name: string; status: "RUNNING" | "FINISHED" | "HANDED"; entries: { label: string; value: string }[] } | null;
  /** ISO moments; the browser shows them in the reader's own format and time zone. */
  createdAt: string;
  firstResponseAt: string | null;
  dueAt: string | null;
  /** Who the host page said the visitor is. Values are plain text and must never be rendered as markup. */
  identity: { userId: string; verified: boolean; attributes: { key: string; value: string }[] } | null;
  rating: { value: "happy" | "neutral" | "unhappy"; comment: string | null } | null;
  /** Help articles matching the visitor's last message; empty when nothing matches or the bot is off. */
  suggested: { id: string; title: string; path: string }[];
  target: { state: TargetState; label: string } | null;
  /** Set while the conversation is snoozed: how long until it returns, and the moment itself (ISO). */
  snoozed: { left: string; until: string } | null;
  /** Time to solve against the website's target. */
  /** The note of a colleague who passed the conversation on, until someone has answered the visitor. */
  passedOn: string | null;
  resolution: { state: ResolutionState; label: string };
  /** The stored summary, for the team only. */
  summary: (SummaryView & { /** "2 h ago" */ when: string }) | null;
  messages: InboxMessage[];
};

export type InboxMacro = { id: string; name: string; body: string };

/** The public help site of one website, for the Help center card. */
export type InboxHelp = {
  websiteId: number;
  canManage: boolean;
  base: string | null;
  collections: { id: string; title: string; slug: string; count: number }[];
};

export type InboxQuery = {
  view: InboxView;
  q: string;
  breaching: boolean;
  ticket: string | null;
  /** One agent's conversations, opened from the team workload. */
  assignee?: string | null;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT" | null;
  tag?: string | null;
  property?: string | null;
  branch?: string | null;
  /** How many times "Show more" was used, plus one. */
  pages?: number;
  /** "all", "mine" or a website id; null is the member's default filter. */
  website?: string | null;
};
