import { readdirSync } from "node:fs";
import path from "node:path";
import { systemDb } from "@/lib/db";

export class DatabaseVersionError extends Error {}

export type MigrationState = { unknown: string[]; missing: string[] };

/** Compares the migrations in the database with those this release ships. */
export function compareMigrations(applied: string[], shipped: string[]): MigrationState {
  return {
    unknown: applied.filter((name) => !shipped.includes(name)),
    missing: shipped.filter((name) => !applied.includes(name)),
  };
}

export function assertKnownDatabase(state: MigrationState): void {
  if (state.unknown.length > 0) {
    throw new DatabaseVersionError(
      `This database was updated by a newer InvizoCRM (${state.unknown.join(", ")}). Start that release or a later one. Nothing was changed.`,
    );
  }
  if (state.missing.length > 0) {
    throw new DatabaseVersionError(
      `The database needs an update first (${state.missing.join(", ")}). Back it up, then run: pnpm db:deploy`,
    );
  }
}

/** Refuses to run on a database that is newer or older than this release. */
export async function checkDatabaseVersion(): Promise<void> {
  const shipped = readdirSync(path.join(process.cwd(), "prisma", "migrations"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const rows = await systemDb().$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  assertKnownDatabase(
    compareMigrations(
      rows.map((row) => row.migration_name),
      shipped,
    ),
  );
}
