import { createHmac } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { FileVisibility } from "@prisma/client";
import { closeDb, systemDb } from "@/lib/db";
import { ensureBuckets, getObject, listObjects, objectType, putObject } from "@/lib/files/storage";
import { pauseAll } from "@/lib/operations/pause";
import { readTar, tarEnd, tarFile } from "@/lib/operations/tar";
import { settings } from "@/lib/settings/env";
import { APP_VERSION } from "@/lib/version";

/** The parts of bin/backup and bin/restore that need the app's settings. Data goes through standard in and out. */

const AREAS: FileVisibility[] = ["PUBLIC", "PRIVATE"];
const say = (text: string) => console.error(text);

/** Tells two keys apart without giving either away. */
const keyMark = () => createHmac("sha256", settings().ENCRYPTION_KEY).update("invizocrm backup").digest("hex").slice(0, 16);

async function write(bytes: Uint8Array): Promise<void> {
  if (!process.stdout.write(bytes)) await once(process.stdout, "drain");
}

async function saveFiles(): Promise<void> {
  const types: Record<string, string> = {};
  for (const area of AREAS)
    for await (const key of listObjects(area)) types[`${area.toLowerCase()}/${key}`] = await objectType(area, key);
  for (const part of tarFile("types.json", JSON.stringify(types))) await write(part);
  let count = 0;
  for (const name of Object.keys(types)) {
    const [area, key] = split(name);
    const bytes = await getObject(area, key);
    // Deleted since the list was made.
    if (!bytes) continue;
    for (const part of tarFile(name, bytes)) await write(part);
    count += 1;
  }
  await write(tarEnd());
  say(`Saved ${count} files.`);
}

function split(name: string): [FileVisibility, string] {
  const at = name.indexOf("/");
  return [name.slice(0, at) === "public" ? "PUBLIC" : "PRIVATE", name.slice(at + 1)];
}

async function loadFiles(): Promise<void> {
  await ensureBuckets();
  let types: Record<string, string> | null = null;
  let count = 0;
  for await (const { name, body } of readTar(process.stdin)) {
    if (name === "types.json") {
      types = JSON.parse(body.toString()) as Record<string, string>;
      continue;
    }
    if (!types || !(name in types)) throw new Error("files.tar is not a backup of InvizoCRM.");
    await putObject(...split(name), body, types[name]);
    count += 1;
  }
  if (!types) throw new Error("files.tar is empty or broken.");
  say(`Loaded ${count} files.`);
}

const commands: Record<string, () => Promise<void>> = {
  about: async () => console.log(JSON.stringify({ version: APP_VERSION, savedAt: new Date(), key: keyMark() }, null, 2)),
  "check-key": async () => {
    const { key } = JSON.parse(readFileSync(0, "utf8")) as { key: string };
    if (key !== keyMark())
      throw new Error(
        "ENCRYPTION_KEY in .env is not the one this backup was made with. Copy it and APP_SECRET from the old .env. " +
          "If they are lost, add --without-keys: every connected service must then be set up again.",
      );
  },
  "save-files": saveFiles,
  "load-files": loadFiles,
  pause: async () => {
    const { workspaces, cancelled } = await pauseAll();
    // Whoever holds an old session of the lost installation signs in again.
    await systemDb().session.deleteMany();
    say(`Sending is paused in ${workspaces} workspaces, and ${cancelled} messages that were waiting are cancelled.`);
  },
};

const command = commands[process.argv[2] ?? ""];
if (!command) {
  say(`Use bin/backup or bin/restore. Parts: ${Object.keys(commands).join(", ")}.`);
  process.exit(1);
}
command()
  .then(closeDb)
  .then(
    () => process.exit(0),
    (error: Error) => {
      say(error.message);
      process.exit(1);
    },
  );
