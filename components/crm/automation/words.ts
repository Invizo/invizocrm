"use client";

import { useMemo } from "react";
import type { Texts } from "@/lib/automation/sentence";
import { useT } from "@/lib/i18n/client";

/** The texts a rule is put into words with. Its keys are put together from what the rule is made of. */
export function useRuleTexts(): Texts {
  const t = useT("automation") as unknown as Texts["t"];
  const records = useT("records") as unknown as Texts["t"];
  const calendar = useT("calendar") as unknown as Texts["t"];
  const deals = useT("deals") as unknown as Texts["t"];
  return useMemo(() => ({ t, records, calendar, deals }), [t, records, calendar, deals]);
}

export const AUTOMATION = ["automation"];
export const RUNS = ["automation-runs"];
