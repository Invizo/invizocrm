import type { TranslateErrorCode } from "@/lib/support/translate";

const STATUS: Record<TranslateErrorCode, number> = {
  unavailable: 409,
  consent: 409,
  too_long: 400,
  rate_limited: 429,
  failed: 502,
};

export const translateStatus = (code: TranslateErrorCode) => STATUS[code];
