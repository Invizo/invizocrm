import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { arrive, refusedSignIn } from "@/lib/auth/company/arrive";
import { enabledCompany } from "@/lib/auth/company/config";
import { askDirectory } from "@/lib/auth/company/ldap";
import { begin, finish, providerProblem, type Pending } from "@/lib/auth/company/oidc";
import { clearSignInFailures, emailLockedMinutes, recordSignInFailure } from "@/lib/auth/lockout";
import { logSignIn } from "@/lib/auth/log";
import { nextPath } from "@/lib/auth/next-path";
import { rulesForUser } from "@/lib/auth/rules";
import { normalEmail } from "@/lib/auth/tokens";
import { systemDb } from "@/lib/db";
import { ApiError } from "@/lib/http/errors";
import { addressOf } from "@/lib/security/rate-limit";

/** What happens around a sign-in: locks, the log, one session per person, and sign-in through a company system. */

export const SECOND_STEP = new Set(["/two-factor/verify-otp", "/two-factor/verify-totp", "/two-factor/verify-backup-code"]);
const CODE_MINUTES = 10;

/** The signed cookie between password and second step. */
async function challengeOf(ctx: GenericEndpointContext): Promise<string | null> {
  const cookie = ctx.context.createAuthCookie("two_factor");
  return (await ctx.getSignedCookie(cookie.name, ctx.context.secret)) || null;
}

/** The person between password and second step. */
export async function pendingPerson(ctx: GenericEndpointContext) {
  const challenge = await challengeOf(ctx);
  const row = challenge ? await ctx.context.internalAdapter.findVerificationValue(challenge) : null;
  return row
    ? systemDb().user.findUnique({ where: { id: row.value }, include: { twoFactors: { where: { verified: true } } } })
    : null;
}

/** Remembers who a second step is for, because the library forgets it once the code was right. */
const secondSteps = new WeakMap<Request, { userId: string; email: string; onlyWorkspaceId: string | null }>();

const companyStep = (challenge: string) => `company-step-${challenge}`;
async function companyOfStep(ctx: GenericEndpointContext): Promise<string | null> {
  const challenge = await challengeOf(ctx);
  if (!challenge) return null;
  const row = await systemDb().verification.findFirst({ where: { identifier: companyStep(challenge) } });
  return row?.value ?? null;
}

export async function rememberSecondStep(ctx: GenericEndpointContext, person: { id: string; email: string }): Promise<void> {
  if (ctx.request)
    secondSteps.set(ctx.request, { userId: person.id, email: person.email, onlyWorkspaceId: await companyOfStep(ctx) });
}

/** A second step that began at a company's directory opens a session for that workspace only. */
export async function limitedSession<T extends object>(session: T, ctx: GenericEndpointContext | null): Promise<T> {
  if (!ctx || !SECOND_STEP.has(ctx.path)) return session;
  const onlyWorkspaceId = await companyOfStep(ctx);
  return onlyWorkspaceId ? { ...session, method: "LDAP", onlyWorkspaceId, workspaceId: onlyWorkspaceId } : session;
}

export async function refuseWhenLocked(name: string, userId?: string, headers?: Headers): Promise<void> {
  const minutes = await emailLockedMinutes(name);
  if (minutes === 0) return;
  if (userId) await logSignIn(userId, "PASSWORD", "locked", headers);
  throw new APIError("TOO_MANY_REQUESTS", {
    code: "LOCKED",
    message: `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, or reset your password.`,
  });
}

/** The sign-in is complete, second step included. */
async function complete(
  ctx: GenericEndpointContext,
  method: "PASSWORD" | "OIDC" | "LDAP",
  onlyWorkspaceId: string | null,
): Promise<void> {
  const opened = ctx.context.newSession;
  if (!opened) return;
  const { user, session } = opened;
  if (method === "PASSWORD") await clearSignInFailures(user.email);
  await logSignIn(user.id, method, "ok", ctx.headers, onlyWorkspaceId);
  if ((await rulesForUser(user.id)).oneSession)
    await systemDb().session.deleteMany({ where: { userId: user.id, id: { not: session.id } } });
}

const toSignIn = (ctx: GenericEndpointContext, problem: string) =>
  ctx.redirect(`${new URL(ctx.context.baseURL).origin}/sign-in?problem=${problem}`);
const asApiError = (error: unknown): APIError => {
  const known = error instanceof ApiError ? error : providerProblem(error);
  const status =
    known.status === 429
      ? "TOO_MANY_REQUESTS"
      : known.status === 403
        ? "FORBIDDEN"
        : known.status === 503
          ? "SERVICE_UNAVAILABLE"
          : "BAD_GATEWAY";
  return new APIError(status, { code: known.code, message: known.message });
};

export const signInSteps = () =>
  ({
    id: "invizo-steps",
    endpoints: {
      /** Name and password of the company's directory. The path is one after which the library asks for a second step. */
      signInDirectory: createAuthEndpoint(
        "/sign-in/username",
        {
          method: "POST",
          body: z.object({ workspaceId: z.string().max(60), username: z.string().max(200), password: z.string().max(500) }),
        },
        async (ctx) => {
          const { workspaceId, username, password } = ctx.body;
          const company = await enabledCompany(workspaceId);
          if (company?.method !== "LDAP") throw asApiError(refusedSignIn());
          const lock = `directory:${workspaceId}:${normalEmail(username)}`;
          await refuseWhenLocked(lock);
          const startedAt = new Date();
          let userId: string;
          try {
            const answer = await askDirectory(company, username, password);
            if ("refused" in answer) {
              await recordSignInFailure(lock);
              const person = answer.email
                ? await systemDb().user.findUnique({ where: { email: normalEmail(answer.email) } })
                : null;
              if (person) await logSignIn(person.id, "LDAP", "wrong_password", ctx.headers, workspaceId);
              throw new APIError("UNAUTHORIZED", { code: "INVALID", message: "Name or password is not right." });
            }
            userId = await arrive(company, answer, ctx.headers);
          } catch (error) {
            throw error instanceof APIError ? error : asApiError(error);
          }
          await clearSignInFailures(lock);
          const user = await ctx.context.internalAdapter.findUserById(userId);
          const session = await ctx.context.internalAdapter.createSession(userId, false, {
            method: "LDAP",
            onlyWorkspaceId: workspaceId,
            workspaceId,
          });
          directoryStarts.set(ctx.request!, { startedAt, workspaceId, userId });
          await setSessionCookie(ctx, { session, user: user! });
          return ctx.json({ ok: true });
        },
      ),
      /** Only in demo mode: a workspace of the visitor's own, without a password. `startDemo` refuses anywhere else. */
      demoStart: createAuthEndpoint(
        "/demo/start",
        { method: "POST", body: z.object({ timeZone: z.string().max(60).optional() }) },
        async (ctx) => {
          const { startDemo } = await import("@/lib/demo/start");
          let visitor: Awaited<ReturnType<typeof startDemo>>;
          try {
            visitor = await startDemo(addressOf(ctx.headers ?? new Headers()), ctx.body);
          } catch (error) {
            if (error instanceof ApiError) throw asApiError(error);
            console.error("Demo start:", error);
            throw asApiError(new ApiError(503, "demo_failed", "The demo could not start. Try again in a moment."));
          }
          const { userId, workspaceId } = visitor;
          const user = await ctx.context.internalAdapter.findUserById(userId);
          const session = await ctx.context.internalAdapter.createSession(userId, false, {
            onlyWorkspaceId: workspaceId,
            workspaceId,
          });
          await setSessionCookie(ctx, { session, user: user! });
          return ctx.json({ ok: true });
        },
      ),
      companyStart: createAuthEndpoint(
        "/company/start",
        { method: "GET", query: z.object({ workspace: z.string().max(60), next: z.string().max(500).optional() }) },
        async (ctx) => {
          const company = await enabledCompany(ctx.query.workspace);
          if (company?.method !== "OIDC") throw toSignIn(ctx, "company_refused");
          let started: Awaited<ReturnType<typeof begin>>;
          try {
            started = await begin(company, nextPath(ctx.query.next));
          } catch (error) {
            providerProblem(error);
            throw toSignIn(ctx, "provider_failed");
          }
          const { state } = started.pending;
          await systemDb().verification.create({
            data: {
              identifier: `company-${state}`,
              value: JSON.stringify(started.pending),
              expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
            },
          });
          const cookie = ctx.context.createAuthCookie("company", { maxAge: CODE_MINUTES * 60 });
          await ctx.setSignedCookie(cookie.name, state, ctx.context.secret, cookie.attributes);
          throw ctx.redirect(started.url);
        },
      ),
      companyCallback: createAuthEndpoint(
        "/company/callback",
        { method: "GET", query: z.record(z.string(), z.any()) },
        async (ctx) => {
          const cookie = ctx.context.createAuthCookie("company", { maxAge: CODE_MINUTES * 60 });
          const state = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
          ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
          // The answer must come back to the browser that asked, and only once.
          const identifier = `company-${state}`;
          const row =
            state && state === ctx.query.state
              ? await systemDb().verification.findFirst({ where: { identifier, expiresAt: { gt: new Date() } } })
              : null;
          if (!row || (await systemDb().verification.deleteMany({ where: { identifier } })).count === 0)
            throw toSignIn(ctx, "company_again");
          if (ctx.query.error) throw toSignIn(ctx, ctx.query.error === "access_denied" ? "company_cancelled" : "provider_failed");
          const pending = JSON.parse(row.value) as Pending;
          const { workspaceId } = pending;
          const company = await enabledCompany(workspaceId);
          if (company?.method !== "OIDC") throw toSignIn(ctx, "company_refused");
          let userId: string;
          let identity: Awaited<ReturnType<typeof finish>>;
          try {
            identity = await finish(company, new URL(ctx.request!.url).search, pending);
            userId = await arrive(company, identity, ctx.headers);
          } catch (error) {
            if (error instanceof ApiError) throw toSignIn(ctx, error.code);
            providerProblem(error);
            throw toSignIn(ctx, "provider_failed");
          }
          const user = await ctx.context.internalAdapter.findUserById(userId);
          const session = await ctx.context.internalAdapter.createSession(userId, false, {
            method: "OIDC",
            onlyWorkspaceId: workspaceId,
            workspaceId,
            providerSubject: identity.subject,
            providerSession: identity.session,
          });
          await setSessionCookie(ctx, { session, user: user! });
          await complete(ctx, "OIDC", workspaceId);
          throw ctx.redirect(`${new URL(ctx.context.baseURL).origin}${pending.next}`);
        },
      ),
    },
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-in/email" || ctx.path === "/sign-in/username" || SECOND_STEP.has(ctx.path ?? ""),
          // Runs after the two-step plugin, so a sign-in that still needs a code has no session here.
          handler: createAuthMiddleware(async (ctx) => {
            const failed = ctx.context.returned instanceof APIError ? ctx.context.returned : null;
            if (ctx.path === "/sign-in/email" && typeof ctx.body?.email === "string") {
              if (failed?.statusCode === 401) {
                await recordSignInFailure(ctx.body.email);
                const user = await systemDb().user.findUnique({ where: { email: normalEmail(ctx.body.email) } });
                if (user) await logSignIn(user.id, "PASSWORD", "wrong_password", ctx.headers);
              } else if (!failed) await complete(ctx, "PASSWORD", null);
            }
            if (ctx.path === "/sign-in/username" && !failed && ctx.request) {
              const start = directoryStarts.get(ctx.request)!;
              if (ctx.context.newSession) return complete(ctx, "LDAP", start.workspaceId);
              if ((await limitOpenSteps(start)) === 0)
                throw new APIError("INTERNAL_SERVER_ERROR", { code: "failed", message: "This did not work. Try again." });
            }
            const step = SECOND_STEP.has(ctx.path) && ctx.request ? secondSteps.get(ctx.request) : undefined;
            if (step) {
              if (failed?.statusCode === 401) {
                await recordSignInFailure(step.email);
                await logSignIn(
                  step.userId,
                  step.onlyWorkspaceId ? "LDAP" : "PASSWORD",
                  "wrong_code",
                  ctx.headers,
                  step.onlyWorkspaceId,
                );
              } else if (!failed) await complete(ctx, step.onlyWorkspaceId ? "LDAP" : "PASSWORD", step.onlyWorkspaceId);
            }
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

type DirectoryStart = { startedAt: Date; workspaceId: string; userId: string };
const directoryStarts = new WeakMap<Request, DirectoryStart>();

/**
 * Ties the second step that was just opened to the workspace, before the browser hears of it. Without this the
 * code alone would open a session for all workspaces of the person. Returns how many steps were found.
 */
async function limitOpenSteps({ startedAt, workspaceId, userId }: DirectoryStart): Promise<number> {
  const open = await systemDb().verification.findMany({
    where: {
      identifier: { startsWith: "2fa-" },
      NOT: { identifier: { startsWith: "2fa-attempts-" } },
      value: userId,
      createdAt: { gte: startedAt },
    },
  });
  await systemDb().verification.createMany({
    data: open.map((row) => ({
      identifier: companyStep(row.identifier),
      value: workspaceId,
      expiresAt: new Date(row.expiresAt.getTime() + 60_000),
    })),
  });
  return open.length;
}
