import manifest from "@/package.json";
import { settings } from "@/lib/settings/env";

/** The version of this installation, as released. */
export const APP_VERSION: string = manifest.version;

/** Where the code of exactly this version is. Whoever changed the code names their own address in SOURCE_URL. */
export function sourceAddress(): string | null {
  const own = settings().SOURCE_URL;
  if (own) return own;
  const { repository } = manifest as { repository?: string | { url: string } };
  const url = typeof repository === "string" ? repository : repository?.url;
  return url ? `${url.replace(/^git\+/, "").replace(/\.git$/, "")}/tree/v${APP_VERSION}` : null;
}
