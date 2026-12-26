import { z } from "zod";

/**
 * Every setting the product reads from the environment, checked once at start. Code outside this file reads
 * `settings()`, never `process.env`, so a missing value is named at start instead of failing later in a request.
 */

const secret = z
  .string({ error: "is missing. Run ./bin/setup or set 64 hex characters." })
  .regex(/^[0-9a-f]{64}$/i, "must be 64 hex characters (32 random bytes).");
const required = (hint: string) => z.string({ error: `is missing. ${hint}` });
const address = (protocols: string[], hint: string) =>
  required(hint).refine(
    (value) => {
      try {
        return protocols.includes(new URL(value).protocol);
      } catch {
        return false;
      }
    },
    `must be an address that starts with ${protocols.map((protocol) => `${protocol}//`).join(" or ")}.`,
  );
const bucket = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "must be a valid bucket name.");
const noTrailingSlash = (value: string) => value.replace(/\/+$/, "");
const postgres = ["postgresql:", "postgres:"];
const web = ["http:", "https:"];

/** Nobody types this by accident. Every other value of DEMO_MODE stops the server instead of being guessed at. */
export const DEMO_PHRASE = "everything-is-deleted-after-a-day";
const amount = (usual: number) => z.coerce.number({ error: "must be a number." }).int().min(1).default(usual);
/** What would lead a public demo out of the server. */
const NOT_IN_DEMO = [
  "MAP_STYLE_URL",
  "GEOCODER_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
] as const;

const schema = z
  .object({
    APP_URL: address(web, "Set the address people open in the browser.").transform(noTrailingSlash),
    APP_SECRET: secret,
    ENCRYPTION_KEY: secret,
    DATABASE_URL: address(postgres, "Set the address of the database for the invizo_app user."),
    DATABASE_SYSTEM_URL: address(postgres, "Set the address of the database for the invizo_system user."),
    REDIS_URL: address(["redis:", "rediss:"], "Set the address of Redis or Valkey."),
    STORAGE_ENDPOINT: address(web, "Set the address of the file storage.").transform(noTrailingSlash),
    STORAGE_PUBLIC_URL: address(web, "Set the storage address browsers can reach.").transform(noTrailingSlash),
    STORAGE_REGION: z.string().default("us-east-1"),
    STORAGE_ACCESS_KEY: required("Set the storage access key."),
    STORAGE_SECRET_KEY: required("Set the storage secret key."),
    STORAGE_PUBLIC_BUCKET: bucket.default("invizo-public"),
    STORAGE_PRIVATE_BUCKET: bucket.default("invizo-private"),
    SMTP_URL: address(["smtp:", "smtps:"], "Set the address of the email server."),
    MAIL_FROM: required("Set the sender, for example InvizoCRM <crm@example.com>.").regex(
      /^[^<>]*<[^<>@\s]+@[^<>@\s]+>$|^[^<>@\s]+@[^<>@\s]+$/,
      "must be an email address, with or without a name in front.",
    ),
    PUBLIC_SIGN_UP: z.enum(["true", "false"], { error: "must be true or false." }).default("false"),
    MAP_STYLE_URL: address(web, "").optional(),
    GEOCODER_URL: address(web, "").optional(),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    MICROSOFT_CLIENT_ID: z.string().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    MICROSOFT_TENANT: z.string().default("common"),
    SOURCE_URL: address(web, "").optional(),
    CHAT_PORT: z.coerce.number({ error: "must be a port number." }).int().min(1).max(65535).default(4010),
    DEMO_MODE: z
      .literal(DEMO_PHRASE, { error: `must be empty, or exactly "${DEMO_PHRASE}" on a server that only shows a demo.` })
      .optional(),
    DEMO_WORKSPACES: amount(100),
    DEMO_STARTS_PER_DAY: amount(300),
    DEMO_CHAT_PER_DAY: amount(3_000),
    DEMO_DATABASE_MB: amount(3_000),
  })
  .refine((env) => env.STORAGE_PUBLIC_BUCKET !== env.STORAGE_PRIVATE_BUCKET, {
    path: ["STORAGE_PRIVATE_BUCKET"],
    message: "must differ from STORAGE_PUBLIC_BUCKET, or private documents would be public.",
  })
  .refine((env) => env.DATABASE_URL !== env.DATABASE_SYSTEM_URL, {
    path: ["DATABASE_SYSTEM_URL"],
    message: "must use a different database user than DATABASE_URL, or workspaces are not separated.",
  })
  .superRefine((env, context) => {
    if (!env.DEMO_MODE) return;
    for (const name of NOT_IN_DEMO)
      if (env[name]) context.addIssue({ code: "custom", path: [name], message: "must be empty in demo mode." });
    const { protocol, hostname } = new URL(env.APP_URL);
    if (protocol !== "https:" && !["localhost", "127.0.0.1"].includes(hostname))
      context.addIssue({ code: "custom", path: ["APP_URL"], message: "must start with https:// in demo mode." });
  });

export type Settings = Omit<z.infer<typeof schema>, "PUBLIC_SIGN_UP" | "DEMO_MODE"> & {
  PUBLIC_SIGN_UP: boolean;
  DEMO_MODE: boolean;
};

export class SettingsError extends Error {
  constructor(readonly problems: string[]) {
    super(`InvizoCRM cannot start. Check these settings in .env:\n${problems.map((line) => `  ${line}`).join("\n")}`);
    this.name = "SettingsError";
  }
}

export function readSettings(env: Record<string, string | undefined>): Settings {
  // An empty line in .env means "not set".
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  // The demo sends no email, so it needs no mail server.
  if (given.DEMO_MODE) Object.assign(given, { SMTP_URL: "smtp://demo.invalid", MAIL_FROM: "InvizoCRM demo <crm@demo.invalid>" });
  const result = schema.safeParse(given);
  if (!result.success) {
    throw new SettingsError(result.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`));
  }
  const demo = result.data.DEMO_MODE !== undefined;
  // Strangers share a demo, as they do where everybody can sign up, so the same limits hold for them.
  return { ...result.data, DEMO_MODE: demo, PUBLIC_SIGN_UP: demo || result.data.PUBLIC_SIGN_UP === "true" };
}

let cached: Settings | undefined;

export function settings(): Settings {
  cached ??= readSettings(process.env);
  return cached;
}

export const isProduction = process.env.NODE_ENV === "production";

/** Set by `pnpm test`. Conversations made in bulk by the tests then queue no emails and open no live connections. */
export const isTestRun = process.env.TEST_RUN === "1";
