"use client";

import { useSyncExternalStore } from "react";

/**
 * A page that needs the window's width (an open support conversation) asks the shell to fold the
 * sidebar to its icon rail. The saved sidebar preference is untouched, so leaving the page restores it.
 */
let wanted = false;
const listeners = new Set<() => void>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function setShellFocus(on: boolean) {
  if (wanted === on) return;
  wanted = on;
  listeners.forEach((notify) => notify());
}

export function useShellFocus() {
  return useSyncExternalStore(
    subscribe,
    () => wanted,
    () => false,
  );
}
