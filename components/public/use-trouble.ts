"use client";

import { RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

/** What went wrong on a public page, in the visitor's language: the server's own sentences are English. */
export function useTrouble(): (error: unknown) => string {
  const v = useT("visitor");
  const c = useT("common");
  return (error) => {
    const { code, status } = error instanceof RequestError ? error : { code: "", status: 0 };
    if (code === "time_taken") return v("timeTaken");
    if (status === 404 || status === 410) return v("linkGone");
    if (status === 429) return v("tooMany");
    return c(status ? "failed" : "offline");
  };
}
