import { appInput, listApps, registerApp } from "@/lib/apps/agree";
import { appSignInOn } from "@/lib/apps/provider";
import { api, readBody } from "@/lib/http/api";

/** The apps this workspace registered for sign-in through the browser, and whether that sign-in works here at all. */
export const GET = api(async ({ context }) => ({ signInOn: appSignInOn(), apps: await listApps(context) }));

/** Registers an app. This answer is the only place its secret ever appears. */
export const POST = api(async ({ request, context }) => {
  const input = await readBody(request, appInput);
  return registerApp(context, input, request.headers);
});
