"use client";

import { LoadError } from "@/components/invizo/ui/load-error";
import { useT } from "@/lib/i18n/client";

export default function CrmError({ reset }: { error: Error; reset: () => void }) {
  const t = useT("common");
  return <LoadError message={`${t("loadFailed", { what: "This page" })} ${t("loadFailedWhy")}`} onRetry={reset} />;
}
