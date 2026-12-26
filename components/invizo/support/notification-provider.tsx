"use client";

import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { playChime, soundEnabled } from "@/lib/support/chime";
import type { NotificationFeed, SupportNotification } from "@/lib/support/notifications";

const POLL_VISIBLE_MS = 12_000;
const POLL_HIDDEN_MS = 120_000;
const NOTIFIED_KEY = "invizo.support.notified";
const CHANNEL = "invizo-support-notifications";

export type BrowserPermission = "unsupported" | "default" | "granted" | "denied";
type Prefs = { browserNotifications: boolean; previews: boolean; email: boolean };

type Value = {
  loaded: boolean;
  error: boolean;
  unread: number;
  entries: SupportNotification[];
  refresh: () => Promise<void>;
  markRead: (ticketId: string) => void;
  prefs: Prefs;
  permission: BrowserPermission;
  /** Must be called from a click: it is what asks the browser for permission. */
  enableBrowser: () => Promise<void>;
  disableBrowser: () => Promise<void>;
  setPreviews: (on: boolean) => Promise<void>;
  setEmail: (on: boolean) => Promise<void>;
};

const Ctx = createContext<Value | null>(null);

export function useSupportNotifications(): Value | null {
  return useContext(Ctx);
}

/** The `shell` message that names each kind of notification; the top bar uses the same ones. */
export const KIND_KEY = {
  NEW: "kindNEW",
  REPLY: "kindREPLY",
  ASSIGNED: "kindASSIGNED",
  ESCALATED: "kindESCALATED",
  UNASSIGNED: "kindUNASSIGNED",
  PROPERTY: "kindPROPERTY",
  BREACHING: "kindBREACHING",
  UNSNOOZED: "kindUNSNOOZED",
} as const satisfies Record<SupportNotification["kind"], string>;

function readPermission(): BrowserPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

function loadNotified(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(NOTIFIED_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

function rememberNotified(ids: string[]) {
  try {
    window.localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...new Set([...loadNotified(), ...ids])].slice(-100)));
  } catch {
    // Storage blocked: the notification tag still collapses duplicates.
  }
}

async function savePrefs(patch: Partial<Prefs>): Promise<Prefs | null> {
  const res = await fetch("/api/support/notification-preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }).catch(() => null);
  if (!res?.ok) return null;
  return (await res.json().catch(() => null)) as Prefs | null;
}

export function SupportNotificationProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  // This provider sits in the dashboard shell, above any section, so it reads only what the CRM layout provides.
  const t = useT("shell");
  const [feed, setFeed] = useState<NotificationFeed>({ unread: 0, entries: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [prefs, setPrefsState] = useState<Prefs>({ browserNotifications: false, previews: false, email: true });
  const [permission, setPermission] = useState<BrowserPermission>("default");
  const prefsRef = useRef(prefs);
  const seen = useRef<Set<string> | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  const alertFor = useCallback(
    (entry: SupportNotification) => {
      const current = prefsRef.current;
      if (entry.kind !== "BREACHING" && soundEnabled()) playChime();
      if (!current.browserNotifications || readPermission() !== "granted" || document.hasFocus()) return;
      if (loadNotified().includes(entry.id)) return;
      rememberNotified([entry.id]);
      channel.current?.postMessage({ id: entry.id });
      const kind = t(KIND_KEY[entry.kind]);
      const title = current.previews
        ? entry.kind === "NEW" || entry.kind === "REPLY"
          ? entry.sender
          : kind
        : `InvizoCRM ${t("navSupport")}`;
      const body = current.previews
        ? entry.kind !== "NEW" && entry.kind !== "REPLY"
          ? `${kind}: ${entry.subject}`
          : entry.snippet || entry.subject
        : `${kind} · ${entry.websiteName}`;
      const note = new Notification(title, { body, tag: `${entry.ticketId}:${entry.kind}` });
      note.onclick = () => {
        window.focus();
        router.push(`/support/inbox?ticket=${entry.ticketId}`);
        note.close();
      };
    },
    [router, t],
  );

  const refresh = useCallback(async () => {
    const res = await fetch("/api/support/notifications", { cache: "no-store" }).catch(() => null);
    if (!res?.ok) {
      // Signed out or no workspace is not an error worth showing.
      setError(res ? res.status >= 500 : true);
      setLoaded(true);
      return;
    }
    const data = (await res.json().catch(() => null)) as NotificationFeed | null;
    if (!data) return;
    setError(false);
    setFeed(data);
    setLoaded(true);
    if (seen.current === null) {
      seen.current = new Set(data.entries.map((e) => e.id));
      return;
    }
    for (const entry of data.entries) {
      if (seen.current.has(entry.id)) continue;
      seen.current.add(entry.id);
      alertFor(entry);
    }
  }, [alertFor]);

  useEffect(() => {
    void fetch("/api/support/notification-preferences", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Prefs | null) => data && setPrefsState(data))
      .catch(() => undefined)
      .finally(() => setPermission(readPermission()));
    if ("BroadcastChannel" in window) {
      channel.current = new BroadcastChannel(CHANNEL);
      channel.current.onmessage = (event: MessageEvent<{ id: string }>) => seen.current?.add(event.data.id);
    }
    return () => channel.current?.close();
  }, []);

  useEffect(() => {
    let timer = 0;
    const schedule = (delay = document.visibilityState === "visible" ? POLL_VISIBLE_MS : POLL_HIDDEN_MS) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        await refresh();
        schedule();
      }, delay);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
      schedule();
    };
    schedule(0);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  // The tab title carries the count so a background tab still shows it.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, "");
    document.title = feed.unread > 0 ? `(${feed.unread > 99 ? "99+" : feed.unread}) ${base}` : base;
  }, [feed.unread]);

  const markRead = useCallback((ticketId: string) => {
    setFeed((current) => {
      const entries = current.entries.filter((e) => e.ticketId !== ticketId);
      return { unread: Math.max(0, current.unread - (current.entries.length - entries.length)), entries };
    });
    void fetch("/api/support/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticketId }),
    }).catch(() => undefined);
  }, []);

  const enableBrowser = useCallback(async () => {
    if (readPermission() === "unsupported") return;
    const result = readPermission() === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(readPermission());
    if (result !== "granted") return;
    const saved = await savePrefs({ browserNotifications: true });
    if (saved) setPrefsState(saved);
  }, []);

  const disableBrowser = useCallback(async () => {
    const saved = await savePrefs({ browserNotifications: false });
    if (saved) setPrefsState(saved);
  }, []);

  const setPreviews = useCallback(async (on: boolean) => {
    const saved = await savePrefs({ previews: on });
    if (saved) setPrefsState(saved);
  }, []);

  const setEmail = useCallback(async (on: boolean) => {
    const saved = await savePrefs({ email: on });
    if (saved) setPrefsState(saved);
  }, []);

  const value = useMemo<Value>(
    () => ({
      loaded,
      error,
      unread: feed.unread,
      entries: feed.entries,
      refresh,
      markRead,
      prefs,
      permission,
      enableBrowser,
      disableBrowser,
      setPreviews,
      setEmail,
    }),
    [loaded, error, feed, refresh, markRead, prefs, permission, enableBrowser, disableBrowser, setPreviews, setEmail],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
