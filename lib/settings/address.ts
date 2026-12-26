import { settings } from "@/lib/settings/env";

/** The full address of a page of this installation, for mails, webhooks and the chat script. */
export function appAddress(path = "/"): string {
  return new URL(path, settings().APP_URL).toString();
}
