"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import type { PresenceStatus } from "@/lib/support/presence";

const BEAT_MS = 30_000;

type Value = { status: PresenceStatus; choose: (next: PresenceStatus) => Promise<void>; join: () => void; failed: boolean };

const Ctx = createContext<Value | null>(null);

async function send(status?: PresenceStatus): Promise<PresenceStatus | null> {
  const res = await fetch("/api/support/presence", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(status ? { status } : {}),
    keepalive: true,
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as { status?: PresenceStatus } | null;
  return data?.status ?? null;
}

/**
 * Keeps a support member available while they are signed in, on any page and in a background tab. The status is
 * the server's: every beat reads it back, so all open tabs agree.
 */
export function PresenceProvider({ initial, children }: { initial: PresenceStatus | null; children: React.ReactNode }) {
  const [status, setStatus] = useState<PresenceStatus>(initial ?? "ONLINE");
  const [active, setActive] = useState(initial !== null);
  const [failed, setFailed] = useState(false);
  // A beat that was already on its way must not overwrite a choice made after it left.
  const choices = useRef(0);

  useEffect(() => {
    if (!active) return;
    const beat = async () => {
      const before = choices.current;
      const stored = await send();
      if (stored && choices.current === before) setStatus(stored);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void beat();
    };
    void beat();
    const timer = window.setInterval(() => void beat(), BEAT_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", beat);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", beat);
    };
  }, [active]);

  const choose = useCallback(
    async (next: PresenceStatus) => {
      const mine = ++choices.current;
      const previous = status;
      setStatus(next);
      setFailed(false);
      const stored = await send(next);
      if (stored || choices.current !== mine) return;
      setStatus(previous);
      setFailed(true);
    },
    [status],
  );

  const join = useCallback(() => setActive(true), []);
  const value = useMemo(() => ({ status, choose, join, failed }), [status, choose, join, failed]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The status control in the inbox. Opening the inbox is what makes any member available for chats. */
export function PresenceBeat() {
  const t = useT("support");
  const shell = useT("shell");
  const presence = useContext(Ctx);
  const join = presence?.join;
  useEffect(() => join?.(), [join]);
  if (!presence) return null;
  return (
    <>
      <select
        aria-label={t("presenceLabel")}
        title={t("presenceTitle")}
        value={presence.status}
        onChange={(e) => void presence.choose(e.target.value as PresenceStatus)}
        className="shell-select support-presence"
      >
        <option value="ONLINE">{shell("presenceOnline")}</option>
        <option value="BUSY">{shell("presenceBusy")}</option>
        <option value="AWAY">{shell("presenceAway")}</option>
      </select>
      {presence.failed ? (
        <span role="alert" className="support-muted">
          {t("presenceFailed")}
        </span>
      ) : null}
    </>
  );
}
