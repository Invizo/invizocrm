/** Contract between the embed script, the widget iframe and the public chat API. */

export const WIDGET_KEY_PATTERN = /^wk_[A-Za-z0-9_-]{20,40}$/;

/** Messages the embed script and the iframe exchange through postMessage. */
export type WidgetIdentity = {
  userId: string;
  email?: string;
  name?: string;
  signature?: string;
  attributes?: Record<string, string | number | boolean>;
};
export type HostToFrame =
  | { type: "support-widget:token"; token: string | null; identity: WidgetIdentity | null }
  | { type: "support-widget:identity"; identity: WidgetIdentity | null }
  | { type: "support-widget:state"; open: boolean };
export type FrameToHost = { type: "support-widget:need-token" };

export type PrechatField = { key: string; label: string; required: boolean };

export type SessionRequest = {
  hostOrigin?: string | null;
  prechat?: Record<string, string> | null;
  identity?: WidgetIdentity | null;
  resume?: string | null;
  continueToken?: string | null;
};
export type SessionResponse = {
  token: string;
  identified: boolean;
  history: boolean;
  fields: PrechatField[];
  hasEmail?: boolean;
  resume?: string;
};

export type ChatMessage = {
  id: string;
  from: "visitor" | "agent" | "system" | "bot";
  body: string;
  at: string;
  sources?: { heading: string; link: string | null }[];
  turnId?: string;
};

export type PublicErrorCode = "forbidden_origin" | "unauthorized" | "prechat_required" | "rate_limited" | "not_found";
export type ErrorBody = { error: string; code?: string };

export const PUBLIC_ACTIONS = ["session", "messages", "resolve", "handoff", "feedback", "rating", "typing"] as const;
export type PublicAction = (typeof PUBLIC_ACTIONS)[number];
