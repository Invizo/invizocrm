"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

const PULSE_MS = 3000;
/** While a change stream is healthy the pulse is only a safety net for a signal that never arrived. */
const SAFETY_MS = 30_000;
/** A stream that has sent nothing, not even its heartbeat, for this long is treated as dead. */
const SILENCE_MS = 45_000;

/** Keeps an open inbox current without a reload: a change in any conversation refetches the page data, the visitor's typing comes back as a flag, `colleague` names someone else writing a reply here, `writing` names the websites where a first message is being written, and `reconnecting` says the live connection dropped and the inbox asks by itself every few seconds. */
export function useInboxPulse(websiteIds: number[], ticketId: string | null) {
  // The ids arrive as a new array on every render; the effect depends on their text.
  const websites = websiteIds.join(",");
  const router = useRouter();
  const [typing, setTyping] = useState<{ ticketId: string | null; on: boolean; colleague: string | null }>({
    ticketId: null,
    on: false,
    colleague: null,
  });
  const [writing, setWriting] = useState("");
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    let last: string | null = null;
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      const res = await fetch(
        `/api/support/pulse?websites=${websites}${ticketId ? `&ticket=${encodeURIComponent(ticketId)}` : ""}`,
        { cache: "no-store" },
      ).catch(() => null);
      const data = res?.ok
        ? ((await res.json().catch(() => null)) as {
            stamp: string;
            typing: boolean;
            colleague: string | null;
            writing: string[];
          } | null)
        : null;
      if (!data || stopped) return;
      setTyping({ ticketId, on: data.typing, colleague: data.colleague });
      setWriting(data.writing.join(", "));
      if (last !== null && last !== data.stamp) router.refresh();
      last = data.stamp;
    };
    // The stream only says "something changed"; the pulse route still answers what, with its own checks.
    let timer = 0;
    let es: EventSource | null = null;
    let silence = 0;
    let retry = 0;
    let delay = 2000;
    let healthy = false;
    const every = () => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, healthy ? SAFETY_MS : PULSE_MS);
    };
    const drop = () => {
      es?.close();
      es = null;
      window.clearTimeout(silence);
      if (healthy) {
        healthy = false;
        every();
      }
      if (stopped || document.visibilityState !== "visible") return;
      setReconnecting(true);
      window.clearTimeout(retry);
      retry = window.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 60_000);
    };
    const connect = () => {
      if (stopped || es || typeof EventSource === "undefined" || document.visibilityState !== "visible") return;
      const source = new EventSource(`/api/support/stream${ticketId ? `?ticket=${encodeURIComponent(ticketId)}` : ""}`);
      es = source;
      const arm = () => {
        window.clearTimeout(silence);
        silence = window.setTimeout(drop, SILENCE_MS);
      };
      arm();
      source.onmessage = (event) => {
        arm();
        setReconnecting(false);
        if (!healthy) {
          healthy = true;
          delay = 2000;
          every();
        }
        if ((JSON.parse(event.data) as { t?: string }).t !== "hb") void tick();
      };
      source.onerror = drop;
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") connect();
      else drop();
      void tick();
    };
    void tick();
    every();
    connect();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(retry);
      window.clearTimeout(silence);
      es?.close();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [websites, ticketId, router]);

  const here = typing.ticketId === ticketId;
  return { typing: typing.on && here, colleague: here ? typing.colleague : null, writing, reconnecting };
}

const TYPING_EVERY_MS = 3000;
let typedAt = 0;

/** Tells the visitor's chat that an agent is writing; repeated while they type, at most once every few seconds. */
export function signalAgentTyping(websiteId: number, ticketId: string) {
  if (Date.now() - typedAt < TYPING_EVERY_MS) return;
  typedAt = Date.now();
  void fetch(`/api/support/tickets/${ticketId}/typing`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ websiteId }),
  }).catch(() => undefined);
}
