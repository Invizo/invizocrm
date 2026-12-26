import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_PHRASE, readSettings, SettingsError } from "./env";

const complete = {
  APP_URL: "http://localhost:4700/",
  APP_SECRET: "a".repeat(64),
  ENCRYPTION_KEY: "b".repeat(64),
  DATABASE_URL: "postgresql://invizo_app:x@localhost:5432/crm",
  DATABASE_SYSTEM_URL: "postgresql://invizo_system:x@localhost:5432/crm",
  REDIS_URL: "redis://localhost:6379",
  STORAGE_ENDPOINT: "http://localhost:8333",
  STORAGE_PUBLIC_URL: "http://localhost:8333",
  STORAGE_ACCESS_KEY: "key",
  STORAGE_SECRET_KEY: "secret",
  SMTP_URL: "smtp://localhost:1025",
  MAIL_FROM: "InvizoCRM <crm@example.com>",
};

function problems(env: Record<string, string | undefined>): string[] {
  try {
    readSettings(env);
  } catch (error) {
    assert.ok(error instanceof SettingsError);
    return error.problems;
  }
  return [];
}

test("complete settings are read, with defaults", () => {
  const read = readSettings(complete);
  assert.equal(read.APP_URL, "http://localhost:4700");
  assert.equal(read.PUBLIC_SIGN_UP, false);
  assert.equal(read.STORAGE_PRIVATE_BUCKET, "invizo-private");
  assert.equal(read.MAP_STYLE_URL, undefined);
});

test("every missing setting is named at once", () => {
  const found = problems({});
  for (const name of Object.keys(complete)) {
    assert.ok(
      found.some((line) => line.startsWith(`${name} is missing`)),
      `${name} is not named`,
    );
  }
});

test("an empty value counts as missing", () => {
  assert.deepEqual(problems({ ...complete, REDIS_URL: "" }), ["REDIS_URL is missing. Set the address of Redis or Valkey."]);
});

test("wrong values are named with what they must be", () => {
  const found = problems({ ...complete, APP_SECRET: "short", DATABASE_URL: "mysql://x", PUBLIC_SIGN_UP: "yes" });
  assert.equal(found.length, 3);
  assert.match(found.join("\n"), /APP_SECRET must be 64 hex characters/);
  assert.match(found.join("\n"), /DATABASE_URL must be an address that starts with postgresql:\/\//);
  assert.match(found.join("\n"), /PUBLIC_SIGN_UP must be true or false/);
});

test("one bucket for public and private files is refused", () => {
  assert.match(problems({ ...complete, STORAGE_PRIVATE_BUCKET: "invizo-public" })[0], /private documents would be public/);
});

test("one database user for both connections is refused", () => {
  assert.match(problems({ ...complete, DATABASE_SYSTEM_URL: complete.DATABASE_URL })[0], /workspaces are not separated/);
});

test("the message never repeats a secret", () => {
  assert.doesNotMatch(problems({ ...complete, APP_SECRET: "my-real-secret" }).join(""), /my-real-secret/);
});

test("demo mode needs its whole phrase, no outside services and an address with https", () => {
  assert.equal(readSettings(complete).DEMO_MODE, false);
  for (const value of ["1", "true", "yes", "on", DEMO_PHRASE.toUpperCase()])
    assert.match(problems({ ...complete, DEMO_MODE: value }).join(), /DEMO_MODE must be empty/, value);
  const demo = { ...complete, DEMO_MODE: DEMO_PHRASE };
  assert.equal(readSettings(demo).DEMO_MODE, true);
  assert.match(readSettings(demo).SMTP_URL, /demo\.invalid/, "a real mail server is not even read");
  assert.match(problems({ ...demo, GEOCODER_URL: "https://maps.example.com" }).join(), /GEOCODER_URL/);
  assert.match(problems({ ...demo, GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" }).join(), /GOOGLE_CLIENT/);
  assert.match(problems({ ...demo, APP_URL: "http://demo.example.com" }).join(), /https/);
});
