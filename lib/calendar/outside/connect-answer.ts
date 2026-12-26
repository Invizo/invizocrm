import { CONNECT_COOKIE } from "@/lib/calendar/outside/accounts";
import { settings } from "@/lib/settings/env";

/** The address to go to, and a cookie that only the answer from there gets to see. */
export function connectAnswer({ url, keep }: { url: string; keep: string }): Response {
  const secure = settings().APP_URL.startsWith("https:") ? "; Secure" : "";
  return Response.json(
    { url },
    {
      headers: {
        "set-cookie": `${CONNECT_COOKIE}=${encodeURIComponent(keep)}; Path=/api/connect; Max-Age=900; HttpOnly; SameSite=Lax${secure}`,
      },
    },
  );
}
