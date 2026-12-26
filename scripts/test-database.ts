/** The database, Redis number and buckets that only tests and checks use, next to the ones of the installation. */
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const TEST_DATABASE = "invizocrm_test";
const withDatabase = (address: string | undefined, name: string) => {
  if (!address) throw new Error("Run ./bin/setup and pnpm services first.");
  const url = new URL(address);
  url.pathname = `/${name}`;
  return url.toString();
};

/** Creates the test database when it is missing, brings it up to date, and gives the settings to use it with. */
export async function testEnvironment(): Promise<NodeJS.ProcessEnv> {
  const owner = process.env.DATABASE_OWNER_URL;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    TZ: "UTC",
    DATABASE_OWNER_URL: withDatabase(owner, TEST_DATABASE),
    DATABASE_URL: withDatabase(process.env.DATABASE_URL, TEST_DATABASE),
    DATABASE_SYSTEM_URL: withDatabase(process.env.DATABASE_SYSTEM_URL, TEST_DATABASE),
    REDIS_URL: `${process.env.REDIS_URL?.replace(/\/\d*$/, "")}/9`,
    STORAGE_PUBLIC_BUCKET: "invizo-test-public",
    STORAGE_PRIVATE_BUCKET: "invizo-test-private",
    // The copied support tests switch their database parts on with these.
    TEST_RUN: "1",
  };

  const admin = new PrismaClient({ datasourceUrl: owner });
  const found = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${TEST_DATABASE}`;
  if (found.length === 0) await admin.$executeRawUnsafe(`CREATE DATABASE ${TEST_DATABASE}`);
  await admin.$disconnect();
  const migrated = spawnSync("node_modules/.bin/prisma", ["migrate", "deploy"], { env, encoding: "utf8" });
  if (migrated.status !== 0) throw new Error(migrated.stdout + migrated.stderr);
  return env;
}
