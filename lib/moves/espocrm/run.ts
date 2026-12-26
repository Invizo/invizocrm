import { randomUUID } from "node:crypto";
import type { ConsentChannel, EspoRun, Prisma } from "@prisma/client";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { checkContent, cleanFileName, MAX_DOCUMENT_BYTES } from "@/lib/files/kinds";
import { deleteObjects, putObject } from "@/lib/files/storage";
import { recordChange, type Actor } from "@/lib/history/record";
import { fill, here, readKey } from "@/lib/moves/espocrm/connection";
import { espo, EspoError, few, PAGE, type Espo, type OldRecord } from "@/lib/moves/espocrm/client";
import { addressesOf, digest, momentOf, turn, words, type Target, type Turned, type Where } from "@/lib/moves/espocrm/turn";
import {
  isMapped,
  isOldType,
  KIND_OF,
  noCount,
  OLD_TYPES,
  WITH_NOTES,
  type Counts,
  type Found,
  type Mapping,
  type OldType,
} from "@/lib/moves/espocrm/types";
import { enqueue } from "@/lib/queue/jobs";

/**
 * Brings records over page by page. What a page wrote, its counts and the place to go on from are saved together, so an
 * interruption neither loses nor doubles anything. Rows are written directly: no rule, webhook, message, reminder or
 * notification starts from them.
 */
const TURN = 60_000;
/** Longer than the slowest page. Then the worker that had it is gone. */
const STALE = 15 * 60_000;
const AFTER_TYPES = OLD_TYPES.length;
const FILES_AT_ONCE = 20;
const newId = () => `m${randomUUID().replace(/-/g, "")}`;
const json = (value: unknown) => value as Prisma.InputJsonValue;

type Digests = Record<string, string>;
type Row = Record<string, unknown> & { id: string };
type Table = {
  findFirst: (args: object) => Promise<Row | null>;
  findMany: (args: object) => Promise<Row[]>;
  create: (args: object) => Promise<Row>;
  updateMany: (args: object) => Promise<{ count: number }>;
};
const TABLES: Record<string, string> = {
  ...{ company: "company", contact: "contact", lead: "lead", property: "property", request: "request", deal: "deal" },
  ...{ event: "event", task: "task", call: "callLog", document: "file" },
};
const tableOf = (db: Tx, type: string) => (db as unknown as Record<string, Table>)[TABLES[type]];

class Lost extends Error {}

type Work = {
  workspaceId: string;
  run: EspoRun;
  dry: boolean;
  client: Espo;
  where: Omit<Where, "find">;
  actor: Actor;
  starter: string;
  /** The team of the person who started it, for records without one. */
  leaveOut: ReadonlySet<string>;
  found: Found;
  /** A trial writes nothing, so it remembers here what would exist. */
  tried: Map<string, Target>;
};

type Read = {
  ref: { type: OldType; id: string };
  record: OldRecord | null;
  posts: OldRecord[];
  links: Link[];
  problem: string | null;
};
type Link = { type: OldType; id: string };

// ------------------------------------------------------------------------------------------------ Reading there

const DOCUMENT_LINKS: [string, OldType][] = [
  ...([
    ["accounts", "Account"],
    ["contacts", "Contact"],
    ["leads", "Lead"],
    ["opportunities", "Opportunity"],
  ] as [string, OldType][]),
];

/** A record nobody may read, or that is gone, is a problem of that record. A dead connection stops the run. */
const ofRecord = (error: unknown): error is EspoError =>
  error instanceof EspoError && ["forbidden", "missing", "busy", "answer", "too_large"].includes(error.code);

async function readOne(work: Work, type: OldType, id: string): Promise<Read> {
  const { client } = work;
  const read: Read = { ref: { type, id }, record: null, posts: [], links: [], problem: null };
  try {
    read.record = await client.read(type, id);
    if (WITH_NOTES.has(type)) {
      const stream = await client.related(type, id, "stream").catch((error) => {
        if (error instanceof EspoError && error.code === "forbidden") return [];
        throw error;
      });
      read.posts = stream.filter((entry) => entry.type === "Post" && (!entry.parentId || entry.parentId === id));
    }
    if (type === "Document")
      for (const [link, target] of DOCUMENT_LINKS) {
        const list = await client.related("Document", id, link).catch((error) => {
          if (error instanceof EspoError && ["forbidden", "missing"].includes(error.code)) return [];
          throw error;
        });
        read.links.push(...list.map((entry) => ({ type: target, id: entry.id })));
      }
  } catch (error) {
    if (!ofRecord(error)) throw error;
    read.problem = error.message;
  }
  return read;
}

// ------------------------------------------------------------------------------------------------ One page

type Page = {
  db: Tx;
  work: Work;
  counts: Counts;
  problems: Prisma.EspoProblemCreateManyInput[];
  /** What the records of this page and those they point to became. Null: gone or never here. */
  known: Map<string, Target | null>;
};

const count = (page: Page, type: keyof Counts) => (page.counts[type] ??= noCount());

async function find(page: Page, type: string, id: string): Promise<Target | null> {
  if (!id) return null;
  const key = `${type}:${id}`;
  const tried = page.work.tried.get(key);
  if (tried) return tried;
  if (page.known.has(key)) return page.known.get(key)!;
  const row = await page.db.espoRecord.findFirst({ where: { oldType: type, oldId: id } });
  const target = row && (await alive(page.db, row.recordType, row.recordId)) ? { type: row.recordType, id: row.recordId } : null;
  page.known.set(key, target);
  return target;
}

async function alive(db: Tx, type: string, id: string): Promise<Row | null> {
  if (!TABLES[type] || !id) return null;
  const row = await tableOf(db, type).findFirst({ where: { id } });
  return row && !row.erasedAt ? row : null;
}

function problem(page: Page, type: string, id: string, name: string, reason: string) {
  const { workspaceId, run } = page.work;
  if (page.problems.some((entry) => entry.oldType === type && entry.oldId === id)) return;
  page.problems.push({
    workspaceId,
    runId: run.id,
    oldType: type,
    oldId: id,
    name: name.slice(0, 200),
    reason: reason.slice(0, 500),
  });
}

/** Somebody who is here already under the same address or name, and does not stand for another old record. */
async function already(page: Page, old: OldType, id: string, turned: Turned): Promise<Row | null> {
  const { db } = page;
  const free = async (rows: Row[]) => {
    for (const row of rows) {
      const taken = await db.espoRecord.count({ where: { recordType: turned.type, recordId: row.id } });
      if (!taken && ![...page.work.tried.values()].some((entry) => entry.id === row.id)) return row;
    }
    return null;
  };
  const byFile = await db.moveRecord.findMany({ where: { product: "espocrm", oldId: id, recordType: turned.type }, take: 5 });
  for (const row of byFile) {
    const found = await alive(db, turned.type, row.recordId);
    if (found && (await free([found]))) return found;
  }
  if (!isMapped(old) || !["companies", "contacts", "leads"].includes(KIND_OF[old])) return null;
  const table = tableOf(db, turned.type);
  const { name, emails, phones } = turned;
  const same = { name: { equals: name, mode: "insensitive" } };
  const orderBy = { createdAt: "asc" };
  const ways: object[] =
    turned.type === "lead"
      ? [...(emails.length ? [{ email: { in: emails } }] : []), ...(phones.length ? [{ phone: { in: phones }, ...same }] : [])]
      : turned.type === "contact"
        ? [
            ...(emails.length ? [{ emails: { hasSome: emails } }] : []),
            ...(phones.length ? [{ phones: { hasSome: phones }, ...same }] : []),
          ]
        : [same];
  for (const where of ways) {
    const erasable = turned.type === "company" ? {} : { erasedAt: null };
    const row = await free(await table.findMany({ where: { ...where, ...erasable }, orderBy, take: 20 }));
    if (row) return row;
  }
  return null;
}

const digestsOf = (values: Record<string, unknown>): Digests =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name, digest(name, value)]));

/** Fields that cannot be empty here. */
const NEVER_EMPTY = new Set(["name", "purpose", "status", "kind", "source", "currency"]);

async function one(page: Page, read: Read): Promise<void> {
  const { db, work } = page;
  const { type: old, id } = read.ref;
  const counted = count(page, old);
  const refuse = async (name: string, reason: string) => {
    counted.refused += 1;
    problem(page, old, id, name, reason);
  };
  if (!read.record) return refuse(id, read.problem ?? "It could not be read.");
  if (old === "Document") return document(page, read);
  const { record } = read;
  const turned = await turn(old, record, { ...work.where, find: (type, other) => find(page, type, other) });
  const label = turned.name || turned.emails[0] || id;
  const mapped = await db.espoRecord.findFirst({ where: { oldType: old, oldId: id } });
  let target = await find(page, old, id);
  const people = old === "Account" || old === "Contact" || old === "Lead" || old === "Target";

  if (mapped && !target) {
    if (people) await optOuts(page, record, null, null);
    counted.gone += 1;
    return;
  }
  if (turned.problems.length) {
    if (people) await optOuts(page, record, target, mapped?.digests as Digests | undefined);
    return refuse(label, turned.problems.join(" "));
  }

  const digests: Digests = mapped ? { ...(mapped.digests as Digests) } : {};
  let changed = false;
  let fresh = false;
  if (!target) {
    const known = await already(page, old, id, turned);
    if (known) {
      target = { type: turned.type, id: known.id };
      digests.linked = "yes";
      counted.linked += 1;
    } else {
      target = { type: turned.type, id: newId() };
      fresh = true;
      if (!work.dry) await create(page, old, record, turned, target.id);
      Object.assign(digests, digestsOf(turned.values));
      counted.created += 1;
    }
  } else if (!digests.linked) changed = await update(page, turned, target, digests, record);

  // After the values, because a call that took place moves from the tasks to the calls.
  page.known.set(`${old}:${id}`, target);
  if (work.dry) work.tried.set(`${old}:${id}`, target);
  if (people) await optOuts(page, record, target, mapped ? (mapped.digests as Digests) : undefined, digests);
  if (fresh && turned.agreed && !work.dry) await agree(page, target, turned);
  if (await keep(page, turned, target, digests)) changed ||= !fresh;
  await notes(page, read, target);

  if (!fresh && !(mapped === null && digests.linked)) counted[changed ? "changed" : "same"] += 1;
  if (!work.dry) {
    const data = { recordType: target.type, recordId: target.id, digests };
    await db.espoRecord.upsert({
      where: { workspaceId_oldType_oldId: { workspaceId: work.workspaceId, oldType: old, oldId: id } },
      create: { workspaceId: work.workspaceId, oldType: old, oldId: id, ...data },
      update: data,
    });
  }
}

async function create(page: Page, old: OldType, record: OldRecord, turned: Turned, id: string): Promise<void> {
  const { db, work } = page;
  const { workspaceId, starter, where } = work;
  const made = momentOf(record.createdAt);
  const createdAt = made && made < where.now ? made : where.now;
  const values: Record<string, unknown> = { ...turned.values };
  if (turned.type === "event") {
    if (!(values.agentIds as string[]).length) values.agentIds = [starter];
    Object.assign(values, { source: "import", timeSetAt: where.now });
  } else values.assignedToId ??= starter;
  if (turned.type === "deal") values.stageSince = where.now;
  // A property has no public page until somebody publishes it here.
  await tableOf(db, turned.type).create({ data: { ...values, id, workspaceId, createdById: starter, createdAt } });
  if (turned.type === "deal") await dealPeople(page, id, turned.contactIds);
  if (isMapped(old)) await history(page, turned.type, id, turned.name, "imported");
}

async function history(page: Page, recordType: string, recordId: string, name: string, action: string, changes: object = {}) {
  const { workspaceId, actor } = page.work;
  await page.db.changeEntry.create({
    data: {
      ...{ workspaceId, actorKind: actor.kind, actorId: actor.id, actorName: actor.name, action, recordType, recordId },
      ...{ recordLabel: name.slice(0, 200), changes: json(changes) },
    },
  });
}

const PARTS = ["buyer", "seller", "landlord", "tenant"];
async function dealPeople(page: Page, dealId: string, contactIds: string[]): Promise<void> {
  if (!contactIds.length) return;
  const { db, work } = page;
  const there = new Set((await db.dealContact.findMany({ where: { dealId } })).map((entry) => entry.contactId));
  const people = await db.contact.findMany({ where: { id: { in: contactIds } }, select: { id: true, types: true } });
  await db.dealContact.createMany({
    data: people
      .filter((person) => !there.has(person.id))
      .map((person) => ({
        ...{ workspaceId: work.workspaceId, dealId, contactId: person.id },
        part: person.types.find((type) => PARTS.includes(type)) ?? "buyer",
      })),
    skipDuplicates: true,
  });
}

/** Writes only what changed there since the last run. What somebody changed here in another field stays. */
async function update(page: Page, turned: Turned, target: Target, digests: Digests, record: OldRecord): Promise<boolean> {
  const { db, work } = page;
  if (target.type === "task" && turned.type === "call") {
    if (work.dry) return true;
    await db.task.updateMany({
      where: { id: target.id, doneAt: null },
      data: { doneAt: momentOf(record.modifiedAt) ?? work.where.now },
    });
    target.type = "call";
    target.id = newId();
    await create(page, "Call", record, turned, target.id);
    for (const name of Object.keys(digests)) delete digests[name];
    Object.assign(digests, digestsOf(turned.values));
    return true;
  }
  if (target.type !== turned.type) return false;
  const next = digestsOf(turned.values);
  const values: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(turned.values)) if (next[name] !== digests[name]) values[name] = value;
  for (const name of turned.cleared)
    if (digests[name] && !NEVER_EMPTY.has(name)) {
      const now = (await alive(db, target.type, target.id))?.[name];
      values[name] = Array.isArray(now) ? [] : null;
      delete digests[name];
    }
  if (turned.type === "event" && (values.agentIds as string[] | undefined)?.length === 0) delete values.agentIds;
  if (values.assignedToId === null) delete values.assignedToId;
  if (values.startsAt) values.timeSetAt = work.where.now;
  if (values.stageId) values.stageSince = work.where.now;
  if (!Object.keys(values).length) {
    Object.assign(digests, next);
    return false;
  }
  if (!work.dry) {
    const before = await alive(db, target.type, target.id);
    await tableOf(db, target.type).updateMany({ where: { id: target.id }, data: values });
    if (turned.type === "deal") await dealPeople(page, target.id, turned.contactIds);
    const changes = Object.fromEntries(
      Object.keys(values)
        .filter((name) => !["timeSetAt", "stageSince"].includes(name))
        .map((name) => [name, { from: plain(before?.[name]), to: plain(values[name]) }]),
    );
    if (!["event", "task", "call"].includes(target.type))
      await history(page, target.type, target.id, turned.name, "updated", changes);
  }
  Object.assign(digests, next);
  return true;
}
const plain = (value: unknown) =>
  value instanceof Date
    ? value.toISOString()
    : value && typeof value === "object" && "toFixed" in value
      ? String(value)
      : (value ?? null);

/** One note holds what has no field here. It is written again when that changed there. */
async function keep(page: Page, turned: Turned, target: Target, digests: Digests): Promise<boolean> {
  const { db, work } = page;
  const now = turned.kept ? digest("kept", turned.kept) : undefined;
  if (now === digests.kept) return false;
  if (now) digests.kept = now;
  else delete digests.kept;
  if (work.dry) return true;
  const { workspaceId, actor, where } = work;
  const text = `From EspoCRM\n${turned.kept ?? "Nothing more."}`;
  if (digests.keptId && (await db.note.updateMany({ where: { id: digests.keptId }, data: { text } })).count) return true;
  if (!turned.kept) return true;
  digests.keptId = newId();
  await db.note.create({
    data: {
      ...{ id: digests.keptId, workspaceId, recordType: target.type, recordId: target.id, text },
      ...{ authorId: actor.id, authorName: actor.name, createdAt: where.now },
    },
  });
  return true;
}

/** Notes people wrote in the stream, with their files. */
async function notes(page: Page, read: Read, target: Target): Promise<void> {
  const { db, work } = page;
  if (!read.posts.length) return;
  const { workspaceId } = work;
  const counted = count(page, "Note");
  const there = new Map(
    (await db.espoRecord.findMany({ where: { oldType: "Note", oldId: { in: read.posts.map((post) => post.id) } } })).map(
      (row) => [row.oldId, row],
    ),
  );
  for (const post of read.posts) {
    const files = attachments(post);
    const text = words(post.post).slice(0, 10_000);
    if (!text && !files.length) continue;
    counted.read += 1;
    const known = there.get(post.id);
    const now = digest("text", text);
    if (text && known && (known.digests as Digests).text !== now) {
      const count = work.dry ? 1 : (await db.note.updateMany({ where: { id: known.recordId }, data: { text } })).count;
      if (!work.dry)
        await db.espoRecord.updateMany({ where: { oldType: "Note", oldId: post.id }, data: { digests: { text: now } } });
      counted[count ? "changed" : "gone"] += 1;
    } else if (known) counted.same += 1;
    else if (text) {
      counted.created += 1;
      if (!work.dry) {
        const id = newId();
        await db.note.create({
          data: {
            ...{ id, workspaceId, recordType: target.type, recordId: target.id, text },
            ...{ authorId: work.where.mapping.users[words(post.createdById)] || null },
            authorName: words(post.createdByName).slice(0, 200) || "EspoCRM",
            createdAt: momentOf(post.createdAt) ?? work.where.now,
          },
        });
        await db.espoRecord.create({
          data: { workspaceId, oldType: "Note", oldId: post.id, recordType: "note", recordId: id, digests: { text: now } },
        });
      }
    }
    for (const file of files) await wantFile(page, file, target, read.ref, "File");
  }
}

function attachments(post: OldRecord): { id: string; name: string }[] {
  const names = (post.attachmentsNames ?? {}) as Record<string, unknown>;
  return (Array.isArray(post.attachmentsIds) ? post.attachmentsIds : [])
    .filter((id): id is string => typeof id === "string")
    .map((id) => ({ id, name: words(names[id]) || "file" }));
}

/** Files are fetched at the end, one by one. Until then the row says which are wanted. True: it is new. */
async function wantFile(
  page: Page,
  file: { id: string; name: string },
  on: Target,
  from: Link,
  as: "File" | "Document",
): Promise<boolean> {
  const { db, work } = page;
  const { workspaceId } = work;
  const oldId = `${file.id}:${on.id}`;
  if (await db.espoRecord.count({ where: { oldType: "File", oldId } })) return false;
  if (as === "File") {
    count(page, "File").read += 1;
    count(page, "File").created += 1;
  }
  if (!work.dry)
    await db.espoRecord.create({
      data: {
        ...{ workspaceId, oldType: "File", oldId, recordType: "file", recordId: "" },
        digests: { name: file.name, onType: on.type, onId: on.id, fromType: from.type, fromId: from.id, as },
      },
    });
  return true;
}

async function document(page: Page, read: Read): Promise<void> {
  const { db, work } = page;
  const { id } = read.ref;
  const record = read.record!;
  const counted = count(page, "Document");
  const name = words(record.fileName) || words(record.name) || "document";
  const refuse = (reason: string) => {
    counted.refused += 1;
    problem(page, "Document", id, words(record.name) || name, reason);
  };
  const fileId = words(record.fileId);
  if (!fileId) return refuse("It has no file.");
  const targets: Target[] = [];
  for (const link of read.links) {
    const target = await find(page, link.type, link.id);
    if (target && !targets.some((entry) => entry.id === target.id)) targets.push(target);
  }
  if (!targets.length) return refuse("It is not linked to a record that came over.");
  const mapped = await db.espoRecord.findFirst({ where: { oldType: "Document", oldId: id } });
  let wanted = 0;
  for (const target of targets.slice(0, 5))
    wanted += Number(await wantFile(page, { id: fileId, name }, target, read.ref, "Document"));
  counted[!mapped ? "created" : wanted ? "changed" : "same"] += 1;
  if (work.dry) return;
  await db.espoRecord.upsert({
    where: { workspaceId_oldType_oldId: { workspaceId: work.workspaceId, oldType: "Document", oldId: id } },
    create: {
      workspaceId: work.workspaceId,
      oldType: "Document",
      oldId: id,
      recordType: "document",
      recordId: "",
      digests: { file: fileId },
    },
    update: { digests: { file: fileId } },
  });
}

// ------------------------------------------------------------------------------------------------ Consent

const PHONE_CHANNELS: ConsentChannel[] = ["CALL", "AI_CALL", "TEXT", "WHATSAPP"];

/**
 * A "no" counts for the address, also when the record itself did not come over. The same "no" is not written twice, so
 * a person who agreed again here since is not blocked by the next run.
 */
async function optOuts(
  page: Page,
  record: OldRecord,
  target: Target | null,
  before: Digests | null | undefined,
  after?: Digests,
) {
  const { db, work } = page;
  const { workspaceId } = work;
  const { emails, phones } = addressesOf(record, work.where.country);
  const no = { emails: emails.filter((entry) => entry.no), phones: phones.filter((entry) => entry.no) };
  if (!no.emails.length && !no.phones.length) return;
  const now = digest("no", [no.emails, no.phones]);
  if (after) after.no = now;
  if (before?.no === now) return;
  const counted = count(page, "OptOut");
  counted.read += 1;
  counted.created += 1;
  if (work.dry) return;
  const channels: [ConsentChannel, string[]][] = [
    ["EMAIL", no.emails.map((entry) => entry.value)],
    ...PHONE_CHANNELS.map((channel): [ConsentChannel, string[]] => [channel, no.phones.map((entry) => entry.value)]),
  ];
  await db.blockedAddress.createMany({
    data: channels.flatMap(([channel, values]) => values.map((value) => ({ workspaceId, channel, value }))),
    skipDuplicates: true,
  });
  if (!target || !["contact", "lead"].includes(target.type)) return;
  await db.consent.createMany({
    data: channels
      .filter(([, values]) => values.length)
      .map(([channel]) => ({
        ...{ workspaceId, recordType: target.type, recordId: target.id, channel, allowed: false },
        ...{ source: "import", byName: work.actor.name, createdAt: work.where.now },
      })),
  });
}

/** Only with the wording and the day, and never against a "no" for the address. */
async function agree(page: Page, target: Target, turned: Turned): Promise<void> {
  const { db, work } = page;
  if (!turned.emails.length || !turned.agreed) return;
  if (await db.blockedAddress.count({ where: { channel: "EMAIL", value: { in: turned.emails } } })) return;
  await db.consent.create({
    data: {
      ...{ workspaceId: work.workspaceId, recordType: target.type, recordId: target.id, channel: "EMAIL", allowed: true },
      ...{ source: "import", wording: turned.agreed.wording, byName: work.actor.name, createdAt: turned.agreed.on },
    },
  });
}

// ------------------------------------------------------------------------------------------------ Files

/** Fetches some of the wanted files. True: there is more. */
async function fetchFiles(work: Work, counts: Counts): Promise<boolean> {
  const db = workspaceDb(work.workspaceId);
  const wanted = await db.espoRecord.findMany({
    where: { oldType: "File", recordId: "" },
    orderBy: [{ createdAt: "asc" }, { oldId: "asc" }],
    take: FILES_AT_ONCE,
  });
  for (const row of wanted) {
    const { name, onType, onId, fromType, fromId, as } = row.digests as Digests;
    const where = { workspaceId_oldType_oldId: { workspaceId: work.workspaceId, oldType: "File", oldId: row.oldId } };
    const refuse = async (reason: string) => {
      const type = as as "File" | "Document";
      await workspaceTx(work.workspaceId, async (tx) => {
        await beat(tx, work, {});
        // Forgotten, so that a retry or the next run asks for it again.
        await tx.espoRecord.delete({ where });
        if (type === "Document") await tx.espoRecord.deleteMany({ where: { oldType: "Document", oldId: fromId } });
        const data = { workspaceId: work.workspaceId, runId: work.run.id, oldType: fromType, oldId: fromId };
        const { count: added } = await tx.espoProblem.createMany({
          data: [{ ...data, name: name.slice(0, 200), reason: `The file "${name.slice(0, 200)}" did not come over: ${reason}` }],
          skipDuplicates: true,
        });
        const counted = (counts[type] ??= noCount());
        if (added || type === "File") {
          counted.refused += 1;
          counted.created = Math.max(0, counted.created - 1);
        }
        await tx.espoRun.updateMany({ where: { id: work.run.id }, data: { counts: json(counts) } });
      });
    };
    let bytes: Uint8Array;
    try {
      bytes = await work.client.file(row.oldId.split(":")[0], MAX_DOCUMENT_BYTES);
    } catch (error) {
      if (!ofRecord(error)) throw error;
      await refuse(error.message);
      continue;
    }
    const check = bytes.length ? checkContent("document", bytes) : ({ ok: false, problem: "missing" } as const);
    if (!check.ok) {
      await refuse(check.problem === "too_large" ? "It is too large." : "This kind of file is not accepted.");
      continue;
    }
    const key = `incoming/${randomUUID()}`;
    await putObject("PRIVATE", key, bytes, "application/octet-stream");
    try {
      const file = await workspaceTx(work.workspaceId, async (tx) => {
        await beat(tx, work, {});
        const { workspaceId, starter } = work;
        const made = await tx.file.create({
          data: {
            ...{ workspaceId, visibility: "PRIVATE", key, name: cleanFileName(name), size: bytes.length, status: "PROCESSING" },
            ...{ recordType: onType, recordId: onId, uploadedById: starter },
          },
        });
        await tx.espoRecord.update({ where, data: { recordId: made.id, digests: {} } });
        return made;
      });
      await enqueue("file.process", { workspaceId: work.workspaceId, fileId: file.id }, { jobId: `file-${file.id}` });
    } catch (error) {
      await deleteObjects("PRIVATE", [key]);
      throw error;
    }
  }
  return wanted.length === FILES_AT_ONCE;
}

// ------------------------------------------------------------------------------------------------ The run

/** Holds the run for this transaction. Stops this worker when another one, or a person, took it over. */
async function beat(db: Tx, work: Work, data: Prisma.EspoRunUpdateManyMutationInput): Promise<void> {
  const { run } = work;
  const beatAt = new Date(Math.max(Date.now(), +run.beatAt + 1));
  const { count } = await db.espoRun.updateMany({
    where: { id: run.id, state: "running", step: run.step, offset: run.offset, beatAt: run.beatAt },
    data: { ...data, beatAt },
  });
  if (!count) throw new Lost();
  run.beatAt = beatAt;
}

async function prepare(workspaceId: string, runId: string): Promise<Work | null> {
  const db = workspaceDb(workspaceId);
  const run = await db.espoRun.findFirst({ where: { id: runId, state: "running" } });
  const row = await db.espoConnection.findFirst();
  if (!run || !row?.found) return null;
  const workspace = await db.workspace.findFirstOrThrow({ select: { country: true, currency: true, timeZone: true } });
  const found = row.found as Found;
  const ours = await here(db as unknown as Tx);
  const mapping = fill(found, row.mapping as Mapping, ours);
  const starter = await db.membership.findFirst({ where: { userId: run.startedById }, select: { userId: true } });
  const closed = found.types.filter((type) => type.state !== "ok").map((type) => type.type);
  return {
    ...{ workspaceId, run, found, dry: run.kind === "trial", tried: new Map() },
    client: espo({ address: row.address, key: readKey(row.key) }),
    where: {
      ...{ country: workspace.country, currency: workspace.currency, timeZone: workspace.timeZone, mapping, now: new Date() },
      ...{ fields: Object.fromEntries(found.types.map((type) => [type.type, type.fields])), stages: ours.stages },
    },
    actor: { kind: "PERSON", id: run.startedById, name: run.startedBy },
    starter: starter?.userId ?? run.startedById,
    leaveOut: new Set([...mapping.leaveOut, ...closed]),
  };
}

/** The next records to read, and where to go on after them. Null: this step has no more. */
async function nextRefs(work: Work): Promise<{ refs: Link[]; total: number | null; step: number; offset: number } | null> {
  const { run, client } = work;
  if (run.only) {
    const refs = (run.only as Link[]).slice(run.offset, run.offset + PAGE).filter((ref) => isOldType(ref.type));
    return refs.length ? { refs, total: null, step: 0, offset: run.offset + PAGE } : null;
  }
  const type = OLD_TYPES[run.step];
  if (work.leaveOut.has(type)) return null;
  const { list, total } = await client.list(type, run.offset);
  const refs = list.map((entry) => ({ type, id: String(entry.id) }));
  const last = list.length < PAGE;
  return { refs, total, step: last ? run.step + 1 : run.step, offset: last ? 0 : run.offset + list.length };
}

/** Worker step. Works for about a minute, then hands over to the next one. */
export async function runEspo({ workspaceId, runId }: { workspaceId: string; runId: string }, turnFor = TURN): Promise<void> {
  const work = await prepare(workspaceId, runId);
  if (!work) return;
  const { run } = work;
  const until = Date.now() + turnFor;
  const db = workspaceDb(workspaceId) as unknown as Tx;
  try {
    // A trial remembers its links only while it runs, so after a stop it starts from the top.
    if (work.dry) {
      await beat(db, work, { step: 0, offset: 0, counts: {} });
      Object.assign(run, { step: 0, offset: 0, counts: {} });
      await db.espoProblem.deleteMany({ where: { runId } });
    } else await beat(db, work, {});
    let counts = run.counts as Counts;
    while (run.step < AFTER_TYPES) {
      const next = await nextRefs(work);
      const after = next ?? { refs: [], total: null, step: run.only ? AFTER_TYPES : run.step + 1, offset: 0 };
      const read = await few(after.refs, (ref) => readOne(work, ref.type, ref.id));
      counts = await workspaceTx(
        workspaceId,
        async (tx) => {
          const page: Page = { db: tx, work, counts: structuredClone(counts), problems: [], known: new Map() };
          await beat(tx, work, {});
          for (const entry of read) {
            const counted = count(page, entry.ref.type);
            counted.total = after.total ?? counted.total;
            counted.read += 1;
            await one(page, entry);
          }
          await tx.espoProblem.createMany({ data: page.problems, skipDuplicates: true });
          await tx.espoRun.updateMany({
            where: { id: runId },
            data: { step: after.step, offset: after.offset, counts: json(page.counts) },
          });
          return page.counts;
        },
        { timeout: 180_000 },
      );
      Object.assign(run, { step: after.step, offset: after.offset });
      if (!work.dry && Date.now() > until) return void (await enqueue("moves.espo", { workspaceId, runId }, { attempts: 1 }));
    }
    while (!work.dry && (await fetchFiles(work, counts)))
      if (Date.now() > until) return void (await enqueue("moves.espo", { workspaceId, runId }, { attempts: 1 }));
    await workspaceTx(workspaceId, async (tx) => {
      await beat(tx, work, { state: "done", doneAt: new Date() });
      if (work.dry) return;
      const { address } = await tx.espoConnection.findFirstOrThrow({ select: { address: true } });
      const label = `EspoCRM: ${new URL(address).host}`.slice(0, 200);
      const made = Object.entries(counts).map(([type, entry]) => [type, { from: null, to: entry.created }]);
      await recordChange(tx, workspaceId, work.actor, "moved_in", { type: "move", id: runId, label }, Object.fromEntries(made));
    });
  } catch (error) {
    if (error instanceof Lost) return;
    const known = error instanceof EspoError;
    await db.espoRun.updateMany({
      where: { id: runId, state: "running", beatAt: run.beatAt },
      data: {
        state: "stopped",
        problem: known ? error.message : "Something went wrong here. Continue, or look at the log of the server.",
      },
    });
    if (!known) throw error;
  }
}

/** Every few minutes: goes on with runs whose worker is gone. */
export async function sweepEspo(now = new Date()): Promise<void> {
  const lost = await systemDb().espoRun.findMany({
    where: { state: "running", beatAt: { lt: new Date(+now - STALE) } },
    select: { id: true, workspaceId: true },
    take: 50,
  });
  for (const { id, workspaceId } of lost) await enqueue("moves.espo", { workspaceId, runId: id }, { attempts: 1 });
}
