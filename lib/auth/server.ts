import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { appSignInPlugins, closedPath } from "@/lib/apps/provider";
import { systemDb } from "@/lib/db";
import { clearSignInFailures } from "@/lib/auth/lockout";
import { MAX_PASSWORD, MIN_PASSWORD, passwordProblem } from "@/lib/auth/password";
import { rulesForUser } from "@/lib/auth/rules";
import { limitedSession, pendingPerson, refuseWhenLocked, rememberSecondStep, SECOND_STEP, signInSteps } from "@/lib/auth/steps";
import { normalEmail } from "@/lib/auth/tokens";
import { mailBody } from "@/lib/mail/layout";
import { sendMail } from "@/lib/mail/send";
import { isProduction, settings } from "@/lib/settings/env";

/** Set by lib/auth/handle.ts from what the reverse proxy reports, never taken from the browser. */
export const ADDRESS_HEADER = "x-invizo-address";
const ACCOUNT_PATHS = new Set([
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/two-factor/get-totp-uri",
]);

/**
 * Sign-in with email and password, reset and two-step codes. Accounts are not created here: the setup link,
 * public sign-up and invitations do that in lib/auth/join.ts, so the open sign-up address stays closed.
 */

function createAuth() {
  const env = settings();
  return betterAuth({
    appName: "InvizoCRM",
    baseURL: env.APP_URL,
    secret: env.APP_SECRET,
    trustedOrigins: [env.APP_URL],
    database: prismaAdapter(systemDb(), { provider: "postgresql" }),
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD,
      maxPasswordLength: MAX_PASSWORD,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3_600,
      sendResetPassword: async ({ user, url }) => {
        // The page answers the same in every case. Only the owner of the address learns that recovery is off.
        if (!(await rulesForUser(user.id)).mayRecover) {
          await sendMail({
            to: user.email,
            subject: "Your InvizoCRM password",
            ...mailBody({
              title: "Ask an admin for a new password",
              paragraphs: [
                "Someone, probably you, asked for a new password. Your agency turned off recovery by email.",
                "An admin of your agency can send you a link under Settings, People.",
              ],
              footer: `Sent by InvizoCRM at ${env.APP_URL}`,
            }),
          });
          return;
        }
        await sendMail({
          to: user.email,
          subject: "Reset your InvizoCRM password",
          ...mailBody({
            title: "Reset your password",
            paragraphs: [
              "Someone asked for a new password for this email. The link works once, for one hour.",
              "If that was not you, ignore this email. Your password stays the same.",
            ],
            action: { label: "Choose a new password", url },
            footer: `Sent by InvizoCRM at ${env.APP_URL}`,
          }),
        });
      },
      onPasswordReset: async ({ user }) => clearSignInFailures(user.email),
    },
    session: {
      expiresIn: 30 * 86_400,
      updateAge: 86_400,
      // Declared here so the library carries them over when it replaces a session, for example after a second step.
      additionalFields: Object.fromEntries(
        ["workspaceId", "method", "onlyWorkspaceId", "providerSubject", "providerSession"].map((name) => [
          name,
          { type: "string", required: false, input: false } as const,
        ]),
      ),
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) => {
            // The library keeps only the first half of an IPv6 address. Allowed addresses need all of it.
            const ipAddress = ctx?.headers?.get(ADDRESS_HEADER) ?? session.ipAddress;
            return { data: await limitedSession({ ...session, ipAddress }, ctx) };
          },
        },
      },
    },
    user: { additionalFields: { locale: { type: "string", required: false, input: false } } },
    // Counts per network address. The lock per email below is separate and also covers many addresses.
    rateLimit: {
      enabled: isProduction,
      window: 60,
      max: 120,
      customRules: { "/request-password-reset": { window: 900, max: 5 }, "/two-factor/send-otp": { window: 900, max: 5 } },
    },
    advanced: {
      cookiePrefix: "invizo",
      useSecureCookies: env.APP_URL.startsWith("https://"),
      database: { generateId: false },
      ipAddress: { ipAddressHeaders: [ADDRESS_HEADER] },
    },
    plugins: [
      twoFactor({
        issuer: "InvizoCRM",
        twoFactorCookieMaxAge: 600,
        // People who only sign in through a directory have no password here to confirm with.
        allowPasswordless: true,
        accountLockout: { maxFailedAttempts: 5, durationSeconds: 900 },
        otpOptions: {
          period: 10,
          allowedAttempts: 5,
          storeOTP: "hashed",
          sendOTP: async ({ user, otp }) => {
            await sendMail({
              to: user.email,
              subject: `${otp} is your InvizoCRM code`,
              ...mailBody({
                title: "Your sign-in code",
                paragraphs: ["Enter this code to finish signing in. It works for 10 minutes."],
                code: otp,
                footer: "If you did not just enter your password, someone else has it. Reset it now.",
              }),
            });
          },
        },
      }),
      signInSteps(),
      ...appSignInPlugins(),
      nextCookies(),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Of the sign-in for AI apps only the protocol's own addresses are open. Registering an app and agreeing to
        // one go through lib/apps, which checks the workspace's rules first.
        if (ctx.request && closedPath(ctx.path)) throw new APIError("NOT_FOUND");
        if (ctx.path === "/sign-in/email" && typeof ctx.body?.email === "string") {
          const user = await systemDb().user.findUnique({ where: { email: normalEmail(ctx.body.email) } });
          await refuseWhenLocked(ctx.body.email, user?.id, ctx.headers);
        }
        if (ACCOUNT_PATHS.has(ctx.path)) {
          const found = await getSessionFromCtx(ctx);
          const session = found ? await systemDb().session.findUnique({ where: { id: found.session.id } }) : null;
          // The company's system must not decide over an account that may also belong to other workspaces.
          const mayChange = session?.method === "PASSWORD" || (session?.method === "LDAP" && ctx.path !== "/change-password");
          if (session && (!mayChange || (session.actingUntil && session.actingUntil > new Date())))
            throw new APIError("FORBIDDEN", { code: "ACCOUNT_LOCKED", message: "This cannot be changed in this session." });
          if (session && ctx.path === "/two-factor/enable") {
            const rules = await rulesForUser(session.userId);
            if (!(ctx.body?.method === "otp" ? rules.twoStepByEmail : rules.twoStepByApp))
              throw new APIError("BAD_REQUEST", {
                code: "WAY_OFF",
                message: "Your agency does not allow this way. Use the other one.",
              });
          }
          if (session && ctx.path === "/change-password") await checkNewPassword(ctx.body?.newPassword, session.userId);
        }
        if (ctx.path === "/reset-password") {
          const token = ctx.body?.token ?? ctx.query?.token;
          const row = await systemDb().verification.findFirst({ where: { identifier: `reset-password:${token}` } });
          if (row) await checkNewPassword(ctx.body?.newPassword, row.value);
        }
        if (SECOND_STEP.has(ctx.path) || ctx.path === "/two-factor/send-otp") {
          const person = await pendingPerson(ctx);
          if (!person) return;
          await refuseWhenLocked(person.email, person.id, ctx.headers);
          await rememberSecondStep(ctx, person);
          // Someone who chose the authenticator app would lose its protection if a code by email also worked.
          if (person.twoFactors.length > 0 && ctx.path.endsWith("-otp")) {
            throw new APIError("BAD_REQUEST", {
              code: "USE_AUTHENTICATOR",
              message: "Use the code from your authenticator app or a recovery code.",
            });
          }
        }
      }),
    },
  });
}

async function checkNewPassword(password: unknown, userId: string): Promise<void> {
  if (typeof password !== "string") return;
  const user = await systemDb().user.findUnique({ where: { id: userId } });
  const problem = passwordProblem(password, user?.email, await rulesForUser(userId));
  if (problem) throw new APIError("BAD_REQUEST", { code: "WEAK_PASSWORD", message: problem });
}

type Auth = ReturnType<typeof createAuth>;
let instance: Auth | undefined;

/** Created on first use, so building the app does not need a database or secrets. */
export function auth(): Auth {
  instance ??= createAuth();
  return instance;
}
