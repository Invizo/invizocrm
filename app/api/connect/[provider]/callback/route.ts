import { cookies } from "next/headers";
import { readContext } from "@/lib/access/context";
import { CONNECT_COOKIE, connectPurpose, finishConnect } from "@/lib/calendar/outside/accounts";
import { OutsideCalendarError } from "@/lib/calendar/outside/providers";
import { ApiError } from "@/lib/http/errors";
import { appAddress } from "@/lib/settings/address";

/** Where Google and Microsoft send the browser back to. The settings page says how it went. */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const jar = await cookies();
  const kept = jar.get(CONNECT_COOKIE)?.value;
  const page = connectPurpose(kept) === "mail" ? "mailboxes" : "calendars";
  const back = (how: string) =>
    new Response(null, {
      status: 303,
      headers: {
        location: appAddress(`/settings/${page}?result=${how}`),
        "set-cookie": `${CONNECT_COOKIE}=; Path=/api/connect; Max-Age=0; HttpOnly; SameSite=Lax`,
        "referrer-policy": "no-referrer",
      },
    });
  const signedIn = await readContext();
  if (signedIn.state !== "ok") return back("expired");
  if (query.get("error")) return back(query.get("error") === "access_denied" ? "declined" : "failed");
  try {
    await finishConnect(signedIn.context, (await params).provider, {
      ...{ code: query.get("code"), state: query.get("state"), kept },
    });
    return back("connected");
  } catch (error) {
    if (error instanceof ApiError) return back(error.code === "in_use" ? "taken" : "expired");
    if (error instanceof OutsideCalendarError) return back(error.kind === "refused" ? "rights" : "failed");
    console.error("[connect] connecting failed", error instanceof Error ? error.message.slice(0, 200) : "");
    return back("failed");
  }
}
