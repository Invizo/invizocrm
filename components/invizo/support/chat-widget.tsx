"use client";

import type { PropertyCard } from "@/lib/properties/cards";
import { directionOf, isolated } from "@/lib/i18n/locales";
import { playChime } from "@/lib/support/chime";
import { errorText, type WidgetStrings } from "@/lib/support/widget-strings";
import { chatAccent } from "@/lib/support/widget-accent";
import type { PublicTeam } from "@/lib/support/widget-team";
import type { VisitorConversation } from "@/lib/support/visitor-home";
import type { FlowOpening, FlowWaiting } from "@/lib/support-flows/runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./widget.module.css";
import { Composer } from "./widget/composer";
import { FlowSays, FlowStep } from "./widget/flow";
import { Header } from "./widget/header";
import { Home } from "./widget/home";
import { HomeAsked } from "./widget/homes";
import { AwayForm, DetailsForm, RatingForm, ReplyAddress, StartForm, Suggestions, type Details } from "./widget/prompts";
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  sentAt,
  type Article,
  type Msg,
  type PrechatField,
  type Rating,
  type View,
} from "./widget/shared";
import { Thread } from "./widget/thread";
import { TopBar } from "./widget/top-bar";

type Identity = { userId: string; email?: string; name?: string };

// Remembered per browser so a skipped or sent rating is not asked again for that ticket.
const ratingKey = (ticketId: string) => `invizo-rated-${ticketId}`;
function ratingSeen(ticketId: string, mark = false) {
  try {
    if (mark) localStorage.setItem(ratingKey(ticketId), "1");
    return localStorage.getItem(ratingKey(ticketId)) !== null;
  } catch {
    return false;
  }
}

// What lets a guest come back to their conversation after a reload or a closed browser.
const guestKey = (widgetKey: string) => `invizo-guest-${widgetKey}`;
function storedGuest(widgetKey: string) {
  try {
    return localStorage.getItem(guestKey(widgetKey));
  } catch {
    return null;
  }
}
function keepGuest(widgetKey: string, token: string | null) {
  try {
    if (token) localStorage.setItem(guestKey(widgetKey), token);
    else localStorage.removeItem(guestKey(widgetKey));
  } catch {
    // Storage can be blocked; the guest then starts fresh next time.
  }
}

/** A failure already worded for the visitor. Anything else that is thrown gets the general line. */
class WidgetError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const POLL_MS = 3000;
/** Poll pace while the change stream is healthy; the stream says when to fetch sooner. */
const SAFETY_POLL_MS = 30_000;
const STREAM_SILENCE_MS = 45_000;
const TEAM_MS = 60_000;
const TYPING_EVERY_MS = 3000;

const authHeaders = (token: string, init?: RequestInit): HeadersInit => ({
  Authorization: `Bearer ${token}`,
  ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
});

// The button beside every flow step; the server knows it by this name.
const ASK_PERSON = "person:ask";

function messageBody(message: string, ticketId: string | null, file: File | null, path: string | null, lang: string) {
  if (!file) return JSON.stringify({ message, ticketId, path, lang });
  const form = new FormData();
  form.set("message", message);
  if (ticketId) form.set("ticketId", ticketId);
  if (path) form.set("path", path);
  form.set("lang", lang);
  form.set("file", file);
  return form;
}

type Props = {
  widgetKey: string;
  replyHint: string;
  helpBase: string;
  greeting: string | null;
  botName: string | null;
  accent: string | null;
  prechatFields: PrechatField[];
  /** Offer to leave details once the visitor has written something. */
  askDetails: boolean;
  privacy: { text: string; url: string | null };
  lang: string;
  strings: WidgetStrings;
  /** What to do outside business hours, and whether it is outside them now. */
  offline: { mode: string; away: boolean; backAt: string | null };
  /** Opened from a "Continue the chat" email: one conversation, on our own page. */
  emailedLink?: boolean;
  headerTitle: string | null;
  headerPattern: boolean;
  team: PublicTeam;
};

const NO_DETAILS: Details = { name: "", email: "", phone: "", wantsCall: false, fields: {} };

/** Asks the website around the chat to close it. */
function closePanel() {
  window.parent.postMessage({ type: "support-widget:close" }, "*");
}

export function ChatWidget({
  widgetKey,
  replyHint,
  helpBase,
  greeting,
  botName,
  accent,
  prechatFields,
  askDetails,
  privacy,
  lang,
  strings: t,
  offline,
  emailedLink = false,
  headerTitle,
  headerPattern,
  team: initialTeam,
}: Props) {
  const say = useCallback((e: unknown) => (e instanceof WidgetError ? e.message : t.errGeneric), [t]);
  const time = (at: string) => sentAt(at, lang, t.justNow);
  const identityRef = useRef<Identity | null>(null);
  const [offlineSent, setOfflineSent] = useState(false);
  // True when the host already gave an email, so the offline form does not ask again.
  const [hasEmail, setHasEmail] = useState(false);
  const [offEmail, setOffEmail] = useState("");
  const [offMessage, setOffMessage] = useState("");
  const [rateFor, setRateFor] = useState<string | null>(null);
  const [rateValue, setRateValue] = useState<Rating | null>(null);
  const [rateComment, setRateComment] = useState("");
  const [rateDone, setRateDone] = useState(false);
  const waiters = useRef<(() => void)[]>([]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [ticketId, setTicketId] = useState<string | null>(null);
  const [articles, setArticles] = useState<Article[]>([]);
  const [online, setOnline] = useState(true);
  const [needEmail, setNeedEmail] = useState(false);
  const [email, setEmail] = useState("");
  const [text, setText] = useState("");
  const [agentTyping, setAgentTyping] = useState(false);
  // Shown as the visitor's bubble, with typing dots under it, until the reply is back.
  const [pending, setPending] = useState<string | null>(null);
  const sending = useRef(false);
  const typedAt = useRef(0);
  /** How tall the thread was when it was last followed. */
  const grownTo = useRef(0);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [actions, setActions] = useState(false);
  const convRef = useRef<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [needForm, setNeedForm] = useState(false);
  // The host site is not one the widget may run on: nothing here can be used.
  const [blocked, setBlocked] = useState(false);
  const [rated, setRated] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const lastAt = useRef<string | null>(null);
  // Chat flows: what is shown before the visitor does anything, and what a running one waits for.
  const [opening, setOpening] = useState<FlowOpening | null>(null);
  const [waiting, setWaiting] = useState<FlowWaiting | null>(null);
  // Counts the visitor's own flow turns, so a poll sent before one cannot bring the old step back.
  const turn = useRef(0);
  const [openingTry, setOpeningTry] = useState(0);
  // The page the visitor is on, as the embed script reports it.
  const [path, setPath] = useState<string | null>(null);
  const [about, setAbout] = useState<PropertyCard | null>(null);
  // Read when a session opens, so the lead records the page the visitor started on.
  const pathRef = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<View>("messages");
  const [team, setTeam] = useState(initialTeam);
  const hadForm = useRef(false);
  const focusComposer = useRef(false);
  const seenIds = useRef<Set<string>>(new Set());
  const unreadRef = useRef(0);
  const panelOpen = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // The offer to leave details comes after the first message; "guest" and "done" both close it.
  const [identify, setIdentify] = useState<"open" | "guest" | "done">("open");
  const [details, setDetails] = useState<Details>(NO_DETAILS);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  // Required details are asked for when the visitor sends their question, not before they can write one.
  const [askFirst, setAskFirst] = useState(false);
  const [startedAt] = useState(() => new Date().toISOString());

  // The embed script on the host page knows who is signed in there, if anyone.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== "support-widget:host") return;
      identityRef.current = event.data.identity ?? null;
      waiters.current.splice(0).forEach((resolve) => resolve());
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const askHost = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiters.current.push(resolve);
        window.parent.postMessage({ type: "support-widget:who" }, "*");
        window.setTimeout(resolve, 5000);
      }),
    [],
  );

  // Trades what the host page and the visitor say about themselves for a short-lived conversation token.
  const startSession = useCallback(
    async (prechat?: Record<string, string>) => {
      // An emailed link has no host page to ask; its proof is the token after the #.
      const continueToken = emailedLink ? window.location.hash.slice(1) || "missing" : null;
      if (!emailedLink) await askHost();
      let hostOrigin: string | null = null;
      try {
        hostOrigin = window.location.ancestorOrigins?.[0] ?? new URL(document.referrer).origin;
      } catch {
        hostOrigin = null;
      }
      // The server gives a chat back only to the same guest or the same name, never to whoever uses this browser next.
      const resume = emailedLink ? null : storedGuest(widgetKey);
      const res = await fetch(`/api/support-widget/${widgetKey}/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hostOrigin,
          hostPath: pathRef.current,
          prechat: prechat ?? null,
          privacy: prechat ? privacy.text : null,
          identity: identityRef.current,
          resume,
          continueToken,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 422 && data.code === "prechat_required") {
        setNeedForm(true);
        return null;
      }
      if (data.code === "forbidden_origin") setBlocked(true);
      if (!res.ok)
        throw new WidgetError(
          emailedLink && data.code === "unauthorized" ? t.errExpired : data.code ? errorText(data.code, t) : t.errUnavailable,
          data.code,
        );
      setNeedForm(false);
      if (data.identified || data.hasEmail || prechat?.email) setIdentify("done");
      convRef.current = data.token;
      setHasEmail(Boolean(data.hasEmail || (data.identified && identityRef.current?.email)));
      if (!emailedLink) keepGuest(widgetKey, data.resume ?? null);
      // An identified user, or a returning guest, picks up their latest conversation.
      if (data.history) {
        const past = await fetch(`/api/support-widget/${widgetKey}/history`, {
          headers: { Authorization: `Bearer ${data.token}` },
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (past?.ticketId && past.messages.length) {
          (past.messages as Msg[]).forEach((m) => seenIds.current.add(m.id));
          lastAt.current = past.messages[past.messages.length - 1].at;
          setMessages(past.messages);
          // The emailed conversation is continued even when it was closed: writing in it opens it again.
          if (past.status !== "SOLVED" || emailedLink) setTicketId(past.ticketId);
          if (past.status === "SOLVED" && past.rate && !ratingSeen(past.ticketId)) setRateFor(past.ticketId);
          setWaiting(past.flow ?? null);
        }
      }
      return data.token as string;
    },
    [widgetKey, askHost, emailedLink, privacy.text, t],
  );

  /** `keepalive` lets a message arrive although the visitor already opened the next page. */
  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const token = attempt === 0 && convRef.current ? convRef.current : await startSession();
        if (!token) throw new WidgetError(t.fillDetails, "prechat_required");
        const res = await fetch(`/api/support-widget/${widgetKey}${path}`, { ...init, headers: authHeaders(token, init) });
        if (res.status === 401 && attempt === 0) {
          convRef.current = null;
          continue;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new WidgetError(errorText(data.code, t), data.code);
        return data;
      }
      throw new WidgetError(t.errSession);
    },
    [widgetKey, startSession, t],
  );

  useEffect(() => {
    void startSession().catch((e) => setError(say(e)));
  }, [startSession, say]);

  // A chat left open should not keep saying someone is online after they have gone.
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (!convRef.current || document.visibilityState !== "visible") return;
      const res = await fetch(`/api/support-widget/${widgetKey}/team`, {
        headers: { Authorization: `Bearer ${convRef.current}` },
      }).catch(() => null);
      if (res?.ok) setTeam(await res.json());
    }, TEAM_MS);
    return () => window.clearInterval(timer);
  }, [widgetKey]);

  // Everything that belongs to the conversation on screen.
  const clearConversation = useCallback(() => {
    lastAt.current = null;
    seenIds.current.clear();
    setMessages([]);
    setPending(null);
    setTicketId(null);
    setOpening(null);
    setWaiting(null);
    setArticles([]);
    setActions(false);
    setNeedEmail(false);
    setOfflineSent(false);
    setRateFor(null);
    setRateValue(null);
    setRateComment("");
    setRateDone(false);
    setError(null);
  }, []);

  // identify or logout on the host page: drop everything on screen and start again as the new person.
  useEffect(() => {
    const onIdentity = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== "support-widget:identity") return;
      identityRef.current = event.data.identity ?? null;
      // Signing out forgets the person, so whoever uses this browser next starts clean.
      if (!identityRef.current) keepGuest(widgetKey, null);
      convRef.current = null;
      clearConversation();
      setView("messages");
      setIdentify("open");
      void startSession().catch((e) => setError(say(e)));
    };
    window.addEventListener("message", onIdentity);
    return () => window.removeEventListener("message", onIdentity);
  }, [widgetKey, startSession, say, clearConversation]);

  async function submitForm(event: React.FormEvent) {
    event.preventDefault();
    setDetailsError(null);
    try {
      if (!(await startSession(form))) throw new WidgetError(t.fillDetails);
      setAskFirst(false);
      setIdentify("done");
    } catch (e) {
      setDetailsError(say(e));
      return;
    }
    // The question they wrote before the form goes out now.
    await deliver();
  }

  const merge = useCallback((incoming: Msg[]) => {
    if (!incoming.length) return;
    // Replies that arrive while the panel is closed ring and count on the launcher.
    const fresh = incoming.filter((m) => m.from !== "visitor" && m.from !== "system" && !seenIds.current.has(m.id));
    fresh.forEach((m) => seenIds.current.add(m.id));
    if (fresh.length && (!panelOpen.current || document.visibilityState !== "visible")) {
      unreadRef.current += fresh.length;
      window.parent.postMessage({ type: "support-widget:unread", count: unreadRef.current }, "*");
      playChime();
    }
    lastAt.current = incoming[incoming.length - 1].at;
    setMessages((current) => [
      ...current,
      ...incoming.filter((m) => !current.some((c) => c.id === m.id)).map((m) => ({ ...m, live: true })),
    ]);
  }, []);

  useEffect(() => {
    const clear = () => {
      if (!panelOpen.current || document.visibilityState !== "visible" || !unreadRef.current) return;
      unreadRef.current = 0;
      window.parent.postMessage({ type: "support-widget:unread", count: 0 }, "*");
    };
    const onState = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== "support-widget:state") return;
      panelOpen.current = Boolean(event.data.open);
      if (typeof event.data.path === "string") {
        pathRef.current = event.data.path;
        setPath(event.data.path);
      }
      clear();
    };
    document.addEventListener("visibilitychange", clear);
    window.addEventListener("message", onState);
    return () => {
      document.removeEventListener("visibilitychange", clear);
      window.removeEventListener("message", onState);
    };
  }, []);

  useEffect(() => {
    if (!ticketId) return;
    // A poll still in the air when the visitor changes conversation must not land in the new one.
    let left = false;
    let healthy = false;
    let timer = 0;
    const poll = async () => {
      try {
        const asked = turn.current;
        const query = new URLSearchParams({ ticketId, ...(lastAt.current ? { after: lastAt.current } : {}) });
        const data = await api(`/messages?${query}`);
        // While a message is being sent, its own response brings the reply, after the visitor's bubble.
        if (left || sending.current) return;
        const replies = data.messages.filter((m: Msg) => m.from !== "visitor");
        merge(replies);
        if (data.reachable) setIdentify("done");
        if (asked === turn.current) setWaiting(data.flow ?? null);
        setAgentTyping(Boolean(data.typing) && !replies.length);
        // A solved conversation has nothing left to suggest.
        if (data.status === "SOLVED") {
          setArticles([]);
          setActions(false);
        }
        // An agent closed the chat: ask for a rating once.
        if (data.rate && !ratingSeen(ticketId)) setRateFor(ticketId);
      } catch {
        // A missed poll is retried on the next tick.
      }
    };
    // The stream only says "something changed"; the poll still fetches it. With a healthy stream the poll is a safety net.
    const every = () => {
      window.clearInterval(timer);
      timer = window.setInterval(poll, healthy ? SAFETY_POLL_MS : POLL_MS);
    };
    every();
    let abort: AbortController | null = null;
    let retry = 0;
    let wait = 2000;
    const open = async () => {
      const token = convRef.current;
      if (left || abort) return;
      // The token may not exist yet when the effect starts; look again shortly.
      if (!token) {
        retry = window.setTimeout(open, 2000);
        return;
      }
      const control = (abort = new AbortController());
      let silence = 0;
      const arm = () => {
        window.clearTimeout(silence);
        silence = window.setTimeout(() => control.abort(), STREAM_SILENCE_MS);
      };
      try {
        arm();
        const res = await fetch(`/api/support-widget/${widgetKey}/stream?ticketId=${encodeURIComponent(ticketId)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: control.signal,
        });
        if (!res.ok || !res.body) throw new Error("no stream");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          if (!healthy) {
            healthy = true;
            wait = 2000;
            every();
          }
          if (decoder.decode(value).includes('"changed"')) void poll();
        }
      } catch {
        // Falls through to polling at the normal pace.
      }
      window.clearTimeout(silence);
      abort = null;
      if (healthy) {
        healthy = false;
        every();
      }
      if (!left) {
        retry = window.setTimeout(open, wait);
        wait = Math.min(wait * 2, 60_000);
      }
    };
    void open();
    return () => {
      left = true;
      abort?.abort();
      window.clearTimeout(retry);
      window.clearInterval(timer);
    };
  }, [ticketId, api, merge, widgetKey]);

  // Which home a page shows is for the server to say; the chat only names the page.
  const wantsHome = view === "messages" && !needForm && !blocked;
  useEffect(() => {
    if (!wantsHome || (!path && !ticketId)) return;
    let left = false;
    void api("/about", { method: "POST", body: JSON.stringify({ path, ticketId }) })
      .then((data) => {
        if (!left) setAbout(data.home);
      })
      // The conversation works the same without it.
      .catch(() => undefined);
    return () => {
      left = true;
    };
  }, [wantsHome, path, ticketId, api]);

  const spoken = messages.some((m) => m.from === "visitor");
  const wantsOpening = view === "messages" && !ticketId && !spoken && !needForm && !blocked && !emailedLink;
  // Looking only reads: no conversation exists until the visitor chooses or writes.
  useEffect(() => {
    if (!wantsOpening) return;
    let left = false;
    void api("/opening", { method: "POST", body: JSON.stringify({ path }) })
      .then((data) => {
        if (!left) setOpening(data.opening);
      })
      // Without its opening the chat still works as an ordinary one.
      .catch(() => undefined);
    return () => {
      left = true;
    };
  }, [wantsOpening, path, openingTry, api]);

  // Answering the email prompt moves on to the message box, which is only enabled once the answer is in.
  useEffect(() => {
    if (identify === "open" || !focusComposer.current) return;
    focusComposer.current = false;
    composerRef.current?.focus();
  }, [identify]);

  // After the pre-chat form is submitted, keyboard users land in the message box instead of on a hidden field.
  useEffect(() => {
    if (needForm) hadForm.current = true;
    else if (hadForm.current) composerRef.current?.focus();
  }, [needForm]);

  useEffect(() => {
    // The team header stays in view until there is a conversation to follow.
    if (view === "messages" && (messages.length || articles.length || agentTyping))
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
    grownTo.current = scrollRef.current?.scrollHeight ?? 0;
  }, [messages, articles, agentTyping, pending, waiting, view]);

  // Follows a reply as it is written out, unless the visitor has scrolled up to read. A reply taller than the window
  // stops at its first line.
  function follow() {
    const box = scrollRef.current;
    if (!box) return;
    const before = grownTo.current;
    grownTo.current = box.scrollHeight;
    if (before - box.scrollTop - box.clientHeight >= 160) return;
    const reply = [...box.querySelectorAll(`.${styles.msg}`)].at(-1);
    const start = reply ? reply.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 12 : Infinity;
    box.scrollTop = Math.min(box.scrollHeight - box.clientHeight, start);
  }

  // Repeated every few seconds while the visitor writes, so the agent's inbox can show the dots.
  function signalTyping(value: string) {
    // Before the first message only an open session may announce it: the signal itself must not start one.
    if ((!ticketId && !convRef.current) || !value.trim() || Date.now() - typedAt.current < TYPING_EVERY_MS) return;
    typedAt.current = Date.now();
    void api("/typing", { method: "POST", body: JSON.stringify({ ticketId }) }).catch(() => undefined);
  }

  function clearFile() {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function pickFile(picked: File | undefined) {
    setError(null);
    if (!picked) return;
    if (!IMAGE_TYPES.includes(picked.type) || picked.size > MAX_IMAGE_BYTES) {
      clearFile();
      setError(t.attachRejected);
      return;
    }
    setFile(picked);
  }

  function send(event: React.FormEvent) {
    event.preventDefault();
    if (needForm) {
      if (!text.trim() && !file) return;
      setAskFirst(true);
      return;
    }
    void deliver();
  }

  /** Sends what is in the box, or `said` for a button that answers in the visitor's place. */
  async function deliver(said?: string) {
    const body = said ?? text.trim();
    const picture = said === undefined ? file : null;
    if ((!body && !picture) || busy) return;
    setBusy(true);
    setError(null);
    const written = said ?? text;
    sending.current = true;
    setPending(body || t.sentScreenshot);
    if (said === undefined) setText("");
    try {
      const data = await api("/messages", {
        method: "POST",
        body: messageBody(body, ticketId, picture, path, lang),
        keepalive: !picture,
      });
      turn.current += 1;
      setPending(null);
      typedAt.current = 0;
      setTicketId(data.ticketId);
      setOnline(data.availability.online);
      setOpening(null);
      setWaiting(data.flow ?? null);
      // A conversation that went through a flow comes back whole; otherwise the visitor's message is added here.
      if (data.messages) showThread(data.messages);
      else {
        const images = picture && !data.fileRejected ? [{ name: picture.name, url: URL.createObjectURL(picture) }] : undefined;
        setMessages((current) => [
          ...current,
          { id: `local-${Date.now()}`, from: "visitor", body: body || t.sentScreenshot, at: new Date().toISOString(), images },
        ]);
      }
      if (picture) clearFile();
      if (data.fileRejected) setError(t.attachRejected);
      if (data.suggestions.length) setArticles(data.suggestions);
      if (data.auto) merge([{ id: data.auto.messageId, from: "bot", body: data.auto.text, at: data.auto.at }]);
      await afterReply(data);
    } catch (e) {
      // Nothing was sent: the words go back into the box.
      setText((current) => current || written);
      refused(e);
    } finally {
      sending.current = false;
      setPending(null);
      setBusy(false);
    }
  }

  function showThread(thread: Msg[]) {
    // Only a bot answer not seen before is written out; the rest of the conversation is simply there.
    const shown = thread.map((m) => (m.turnId && !seenIds.current.has(m.id) ? { ...m, live: true } : m));
    thread.forEach((m) => seenIds.current.add(m.id));
    lastAt.current = thread.at(-1)?.at ?? null;
    setMessages(shown);
  }

  const line = (body: string) =>
    setMessages((c) => [...c, { id: `sys-${Date.now()}-${c.length}`, from: "system", body, at: new Date().toISOString() }]);

  const handoffLine = (handoff: { custom?: boolean; message: string; mode: string; email?: string }) =>
    handoff.custom
      ? handoff.message
      : handoff.mode === "live"
        ? t.liveHandoff
        : t.awayHandoff.replace("{email}", () => isolated(lang, handoff.email ?? ""));

  // What follows the visitor's turn: the bot's answer, or what a flow asked for.
  async function afterReply(data: {
    ticketId: string;
    bot?: {
      kind: string;
      messageId?: string;
      at?: string;
      text?: string;
      sources?: Msg["sources"];
      turnId?: string;
      confirm?: string;
      homes?: Msg["homes"];
      act?: Msg["act"];
      times?: Msg["times"];
    } | null;
    handoff?: Parameters<typeof handoffLine>[0];
    needEmail?: boolean;
    offerPerson?: boolean;
  }) {
    const bot = data.bot;
    if (bot?.kind === "answer")
      merge([
        {
          id: bot.messageId as string,
          from: "bot",
          body: bot.text as string,
          at: bot.at as string,
          sources: bot.sources,
          turnId: bot.turnId,
          confirm: bot.confirm,
          homes: bot.homes,
          act: bot.act,
          times: bot.times,
        },
      ]);
    if (bot?.kind === "unsure") {
      line(bot.text as string);
      setActions(true);
    }
    if (bot?.kind === "handoff") {
      line(bot.text as string);
      await person(undefined, data.ticketId);
    }
    if (bot?.kind === "fallback") setActions(true);
    if (data.offerPerson) {
      line(t.flowNoBot);
      setActions(true);
    }
    if (data.handoff) line(handoffLine(data.handoff));
    if (data.needEmail) {
      setNeedEmail(true);
      setError(t.errEmailNeeded);
    }
  }

  function refused(e: unknown) {
    setError(say(e));
    // The flow has moved on: show what is open now.
    if (e instanceof WidgetError && e.code === "flow_changed") {
      setOpeningTry((n) => n + 1);
      setWaiting(null);
    }
  }

  async function choose(optionId: string, words: string) {
    const step = ticketId ? waiting : opening?.waiting;
    if (busy || !step) return;
    setBusy(true);
    setError(null);
    turn.current += 1;
    sending.current = true;
    setPending(words);
    try {
      const data = await api("/flow", {
        method: "POST",
        body: JSON.stringify({
          ticketId,
          flowId: opening?.flowId ?? null,
          versionId: opening?.versionId ?? null,
          stepId: step.stepId,
          optionId,
          path,
          lang,
        }),
      });
      turn.current += 1;
      setTicketId(data.ticketId);
      setOnline(data.availability.online);
      setOpening(null);
      setWaiting(data.flow ?? null);
      setArticles([]);
      setActions(false);
      setPending(null);
      showThread(data.messages);
      await afterReply(data);
      // The pressed button is gone, so focus goes to the box rather than to nowhere.
      window.requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    } catch (e) {
      refused(e);
    } finally {
      sending.current = false;
      setPending(null);
      setBusy(false);
    }
  }

  // Outside business hours the visitor leaves a message that becomes an email ticket.
  async function submitOffline(event: React.FormEvent) {
    event.preventDefault();
    const body = offMessage.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!convRef.current && !(await startSession({ ...form, ...(offEmail ? { email: offEmail.trim() } : {}) })))
        throw new WidgetError(t.fillDetails);
      const data = await api("/messages", { method: "POST", body: messageBody(body, null, null, path, lang), keepalive: true });
      setTicketId(data.ticketId);
      // Keeps the wording they saw beside the address, also when the chat had already started.
      if (offEmail.trim())
        await api("/details", {
          method: "POST",
          body: JSON.stringify({ email: offEmail.trim(), wantsCall: false, fields: {}, privacy: privacy.text, lang }),
        }).catch(() => null);
      await api("/handoff", {
        method: "POST",
        body: JSON.stringify({ ticketId: data.ticketId, email: offEmail.trim() || null }),
      });
      setMessages((c) => [
        ...c,
        { id: `local-${Date.now()}`, from: "visitor", body, at: new Date().toISOString() },
        { id: `sys-${Date.now()}`, from: "system", body: `${t.offlineThanks} ${replyHint}.`, at: new Date().toISOString() },
      ]);
      setOfflineSent(true);
      setIdentify("done");
      setOffMessage("");
    } catch (e) {
      setError(say(e));
    } finally {
      setBusy(false);
    }
  }

  async function sendRating(event: React.FormEvent) {
    event.preventDefault();
    if (!rateFor || !rateValue) return;
    try {
      await api("/rating", {
        method: "POST",
        body: JSON.stringify({ ticketId: rateFor, value: rateValue, comment: rateComment.trim() || null }),
      });
      ratingSeen(rateFor, true);
      setRateDone(true);
    } catch (e) {
      setError(say(e));
    }
  }

  function skipRating() {
    if (rateFor) ratingSeen(rateFor, true);
    setRateFor(null);
  }

  async function submitDetails(event: React.FormEvent) {
    event.preventDefault();
    setDetailsError(null);
    const email = details.email.trim();
    const phone = details.phone.trim();
    if (details.wantsCall && !phone) return setDetailsError(t.phoneNeeded);
    if (!email && !phone) return setDetailsError(t.contactNeeded);
    if (email && !/^\S+@\S+\.\S+$/.test(email)) return setDetailsError(t.badEmail);
    setBusy(true);
    try {
      const saved = await api("/details", {
        method: "POST",
        body: JSON.stringify({
          name: details.name.trim() || null,
          email: email || null,
          phone: phone || null,
          wantsCall: details.wantsCall,
          fields: details.fields,
          privacy: privacy.text,
          lang,
        }),
      });
      focusComposer.current = true;
      setIdentify("done");
      if (email) {
        setEmail(email);
        setHasEmail(true);
        setNeedEmail(false);
      }
      line(details.wantsCall ? t.callNoted.replace("{phone}", () => isolated(lang, saved.phone ?? phone)) : t.detailsSaved);
    } catch (e) {
      setDetailsError(say(e));
    } finally {
      setBusy(false);
    }
  }

  function continueAsGuest() {
    focusComposer.current = true;
    setIdentify("guest");
  }

  async function openConversation(id: string) {
    setView("messages");
    if (id === ticketId) return;
    clearConversation();
    try {
      const past = await api(`/messages?${new URLSearchParams({ ticketId: id })}`);
      (past.messages as Msg[]).forEach((m) => seenIds.current.add(m.id));
      lastAt.current = past.messages.at(-1)?.at ?? null;
      setMessages(past.messages);
      // A closed conversation chosen from the list is continued: writing in it opens it again.
      setTicketId(id);
      setWaiting(past.flow ?? null);
      if (past.rate && !ratingSeen(id)) setRateFor(id);
    } catch (e) {
      setError(say(e));
    }
  }

  const searchHelp = async (query: string) =>
    (await api("/search", { method: "POST", body: JSON.stringify({ query }) })).articles as Article[];
  const loadConversations = async () => (await api("/conversations")).conversations as VisitorConversation[];

  function writeMessage() {
    // From Home this starts afresh; what the visitor had begun typing stays in the box.
    if (view === "home" && (ticketId || messages.length)) clearConversation();
    setView("messages");
    // The box is only there to focus once the messages view is drawn.
    window.requestAnimationFrame(() => composerRef.current?.focus());
  }

  // Open menus and the emoji grid take Escape for themselves; anything else closes the chat.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function rate(turnId: string, helpful: boolean) {
    if (!ticketId) return;
    setRated((r) => ({ ...r, [turnId]: helpful }));
    await api("/feedback", { method: "POST", body: JSON.stringify({ ticketId, turnId, helpful }) }).catch(() =>
      setRated((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== turnId))),
    );
  }

  const [confirming, setConfirming] = useState<string | null>(null);
  async function confirmRun(runId: string, yes: boolean) {
    if (!ticketId || confirming) return;
    setConfirming(runId);
    try {
      const data = await api("/confirm", { method: "POST", body: JSON.stringify({ ticketId, runId, yes }) });
      if (Array.isArray(data.messages)) showThread(data.messages as Msg[]);
    } catch (e) {
      refused(e);
    } finally {
      setConfirming(null);
    }
  }

  async function solved() {
    if (!ticketId) return;
    try {
      await api("/resolve", { method: "POST", body: JSON.stringify({ ticketId }) });
      setArticles([]);
      setWaiting(null);
      line(t.solvedClosed);
      setTicketId(null);
    } catch (e) {
      setError(say(e));
    }
  }

  async function person(withEmail?: string, id: string | null = ticketId) {
    if (!id) return;
    setError(null);
    try {
      const data = await api("/handoff", { method: "POST", body: JSON.stringify({ ticketId: id, email: withEmail ?? null }) });
      setArticles([]);
      setActions(false);
      setNeedEmail(false);
      setWaiting(null);
      line(handoffLine(data));
    } catch (e) {
      if (e instanceof WidgetError && e.code === "email_required") setNeedEmail(true);
      setError(say(e));
    }
  }

  const showOffline =
    !blocked && !emailedLink && offline.away && offline.mode === "form" && !ticketId && !offlineSent && messages.length === 0;
  const askNow = !blocked && !emailedLink && !showOffline && needForm && askFirst;
  // The chatbot asks for a name and an address itself, one at a time and when it needs them.
  const lastReply = messages.findLast((m) => m.from !== "visitor");
  const botTalks = lastReply?.from === "bot" && Boolean(lastReply.turnId || lastReply.act || lastReply.confirm);
  // Offered once, after the visitor has asked something and got their first words out.
  const showDetails =
    askDetails &&
    !botTalks &&
    !blocked &&
    !emailedLink &&
    !showOffline &&
    !needForm &&
    identify === "open" &&
    spoken &&
    Boolean(ticketId) &&
    !pending &&
    !rateFor;
  // From an emailed link there is nothing to write in until its conversation has loaded.
  const locked = blocked || askNow || (emailedLink && !ticketId);
  const hasConversation = Boolean(ticketId);
  const offered = !ticketId && !spoken && !showOffline ? opening : null;
  const step = ticketId ? waiting : (offered?.waiting ?? null);

  const colors = chatAccent(accent);
  return (
    <div
      className={styles.root}
      lang={lang}
      dir={directionOf(lang)}
      style={
        {
          "--chat-accent": colors.accent,
          "--chat-on-accent": colors.onAccent,
          "--chat-accent-text": colors.accentText,
          "--chat-accent-deep": colors.accentDeep,
        } as React.CSSProperties
      }
    >
      <TopBar
        t={t}
        view={view}
        onView={setView}
        helpBase={helpBase}
        onClose={emailedLink ? undefined : closePanel}
        hasConversation={hasConversation}
        onPerson={() => {
          setView("messages");
          void person();
        }}
        onSolved={() => {
          setView("messages");
          void solved();
        }}
        patterned={headerPattern}
      >
        <Header
          t={t}
          lang={lang}
          title={view === "home" ? t.helpTitle : headerTitle || botName || t.headerTitle}
          replyHint={replyHint}
          backAt={offline.backAt}
          team={team}
          compact={view === "messages" && (hasConversation || messages.length > 0 || pending !== null)}
        />
      </TopBar>
      {view === "home" ? (
        <div className={styles.scroll}>
          <Home
            t={t}
            lang={lang}
            helpBase={helpBase}
            search={searchHelp}
            loadConversations={loadConversations}
            onOpen={(id) => void openConversation(id)}
            onNewMessage={writeMessage}
            describe={say}
          />
        </div>
      ) : null}
      {wantsHome ? <HomeAsked home={about} t={t} lang={lang} /> : null}
      <div className={styles.scroll} ref={scrollRef} hidden={view !== "messages"}>
        <Thread
          t={t}
          lang={lang}
          greeting={greeting ?? (showOffline ? null : t.defaultGreeting)}
          startedAt={startedAt}
          time={time}
          messages={messages}
          helpBase={helpBase}
          agentTyping={agentTyping}
          pending={pending}
          onGrow={follow}
          rated={rated}
          onRate={(turnId, helpful) => void rate(turnId, helpful)}
          onSolved={() => void solved()}
          onPerson={() => void person()}
          onConfirm={(runId, yes) => void confirmRun(runId, yes)}
          confirming={confirming}
          onTime={(words) => void deliver(words)}
          before={
            <>
              {offered ? <FlowSays says={offered.says} helpBase={helpBase} t={t} lang={lang} /> : null}
              {offered?.waiting ? (
                <FlowStep
                  t={t}
                  lang={lang}
                  step={offered.waiting}
                  privacy={privacy}
                  disabled={locked || busy}
                  onChoose={(id, words) => void choose(id, words)}
                  onPerson={() => void choose(ASK_PERSON, t.person)}
                />
              ) : null}
              {showOffline ? (
                <AwayForm
                  t={t}
                  fields={needForm ? prechatFields : []}
                  privacy={privacy}
                  values={form}
                  onValues={setForm}
                  askEmail={!hasEmail}
                  email={offEmail}
                  onEmail={setOffEmail}
                  message={offMessage}
                  onMessage={(value) => {
                    setOffMessage(value);
                    signalTyping(value);
                  }}
                  busy={busy}
                  onSubmit={submitOffline}
                />
              ) : null}
            </>
          }
        >
          {askNow ? (
            <StartForm
              t={t}
              fields={prechatFields}
              values={form}
              onValues={setForm}
              privacy={privacy}
              error={detailsError}
              busy={busy}
              onSubmit={submitForm}
            />
          ) : null}
          {ticketId && waiting ? (
            <FlowStep
              t={t}
              lang={lang}
              step={waiting}
              privacy={privacy}
              disabled={locked || busy}
              onChoose={(id, words) => void choose(id, words)}
              onPerson={() => void choose(ASK_PERSON, t.person)}
            />
          ) : null}
          {actions && !articles.length ? (
            <button type="button" className={styles.personLink} onClick={() => person()}>
              {t.person}
            </button>
          ) : null}
          {articles.length ? (
            <Suggestions
              t={t}
              articles={articles}
              helpBase={helpBase}
              online={online}
              onSolved={() => void solved()}
              onPerson={() => void person()}
            />
          ) : null}
          {rateFor ? (
            <RatingForm
              t={t}
              done={rateDone}
              value={rateValue}
              onValue={setRateValue}
              comment={rateComment}
              onComment={setRateComment}
              onSubmit={sendRating}
              onSkip={skipRating}
            />
          ) : null}
          {showDetails ? (
            <DetailsForm
              t={t}
              fields={prechatFields}
              value={details}
              onChange={setDetails}
              privacy={privacy}
              error={detailsError}
              busy={busy}
              onSubmit={submitDetails}
              onGuest={continueAsGuest}
            />
          ) : null}
          {needEmail && !showDetails ? (
            <ReplyAddress t={t} email={email} onEmail={setEmail} onSend={() => void person(email)} />
          ) : null}
        </Thread>
      </div>
      {error && view === "messages" ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <Composer
        t={t}
        hidden={showOffline || view !== "messages"}
        text={text}
        onText={(value) => {
          setText(value);
          signalTyping(value);
        }}
        placeholder={step?.kind !== "ask" ? t.placeholder : step.detail === "email" ? t.enterEmail : t.writeAnswer}
        locked={locked}
        busy={busy}
        file={file}
        onFile={pickFile}
        onRemoveFile={clearFile}
        inputRef={composerRef}
        fileRef={fileRef}
        onSubmit={send}
      />
    </div>
  );
}
