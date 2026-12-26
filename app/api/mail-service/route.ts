import { api, readBody } from "@/lib/http/api";
import {
  activateMailService,
  hookSecretInput,
  mailServiceInput,
  readMailService,
  removeMailService,
  saveHookSecret,
  tryMailService,
} from "@/lib/mail/service";

export const GET = api(({ context }) => readMailService(context));
/** Checks the service and sends the test email. */
export const POST = api(async ({ request, context }) => tryMailService(context, await readBody(request, mailServiceInput)));
/** The test email arrived: the tested service takes over. */
export const PUT = api(({ context }) => activateMailService(context));
export const PATCH = api(async ({ request, context }) =>
  saveHookSecret(context, (await readBody(request, hookSecretInput)).hookSecret),
);
export const DELETE = api(({ context }) => removeMailService(context));
