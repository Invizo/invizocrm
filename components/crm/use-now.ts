"use client";

import { useSyncExternalStore } from "react";

const everyHalfMinute = (notify: () => void) => {
  const timer = window.setInterval(notify, 30_000);
  return () => window.clearInterval(timer);
};
const thisHalfMinute = () => Math.floor(Date.now() / 30_000) * 30_000;

/** The time now, for waiting times and overdue marks that move on while the page stays open. */
export const useNow = (): number => useSyncExternalStore(everyHalfMinute, thisHalfMinute, thisHalfMinute);
