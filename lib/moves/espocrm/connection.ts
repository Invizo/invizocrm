import { Prisma, type EspoRun } from "@prisma/client";
import { z } from "zod";
import { requireSettings } from "@/lib/access/require";
import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { readPipelines, type StageRow } from "@/lib/deals/pipelines";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import { espo, EspoError, type Espo } from "@/lib/moves/espocrm/client";
import { mayChoose, suggest, targetsOf } from "@/lib/moves/espocrm/suggest";
import {
  isMapped,
  isOldType,
  KIND_OF,
  OLD_TYPES,
  type Counts,
  type EspoView,
  type Found,
  type FoundType,
  type MappedType,
  type Mapping,
  type OldField,
  type OldName,
  type OldType,
  type RunView,
} from "@/lib/moves/espocrm/types";
import { enqueue } from "@/lib/queue/jobs";
import { decrypt, encrypt, secretHint } from "@/lib/security/encrypt";

const PURPOSE = "espocrm-key";
const json = (value: unknown) => value as Prisma.InputJsonValue;
const DAY = 86_400_000;
/** Names of people that did not come over do not stay longer than this. */
const KEEP_DAYS = 30;
const STAGES = [...["Prospecting", "Qualification", "Proposal", "Negotiation", "Closed Won", "Closed Lost"]];

export const readKey = (stored: string) => decrypt(stored, PURPOSE);

/** The address people copy from the browser, without what follows the installation itself. */
export function cleanAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    throw invalid("Enter the web address of your EspoCRM, for example https://crm.example.com.", { address: "invalid" });
  }
  if (url.username || url.password) throw invalid("Leave the user name and password out of the address.", { address: "invalid" });
  const local =
    !url.hostname.includes(".") ||
    /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(url.hostname) ||
    url.hostname.endsWith(".local");
  if (url.protocol !== "https:" && !local)
    throw invalid("The address must start with https. Otherwise anybody on the way can read the key.", { address: "invalid" });
  return `${url.origin}${url.pathname.replace(/\/(api(\/v1)?\/?|index\.php)?$/i, "").replace(/\/+$/, "")}`;
}

export const connectInput = z.object({ address: z.string().trim().min(3).max(300), key: z.string().trim().max(300).optional() });

const refused = (error: unknown): never => {
  if (error instanceof EspoError) throw invalid(error.message);
  throw error;
};

/** Looks at every type of record with the key of the API user, and says which it may not read. */
async function look(client: Espo): Promise<Found> {
  const types: FoundType[] = [];
  let stages: string[] = [];
  for (const type of OLD_TYPES) {
    let first: Awaited<ReturnType<Espo["list"]>>;
    try {
      first = await client.list(type, 0, 1);
    } catch (error) {
      if (!(error instanceof EspoError) || !["forbidden", "missing"].includes(error.code)) throw error;
      types.push({ type, state: error.code === "forbidden" ? "no_access" : "absent", total: null, fields: [] });
      continue;
    }
    let fields: OldField[] = [];
    if (isMapped(type)) {
      let known: Record<string, { type?: string; options?: unknown }> = {};
      try {
        known = await client.fieldsOf(type);
      } catch (error) {
        if (!(error instanceof EspoError) || error.code === "key" || error.code === "unreachable") throw error;
      }
      // Without the description of its fields, a first record shows what there is.
      if (!Object.keys(known).length && first.list[0]) {
        const sample = await client.read(type, first.list[0].id);
        known = Object.fromEntries(
          Object.entries(sample)
            .filter(
              ([name, value]) => (typeof value !== "object" || Array.isArray(value)) && !/(Ids?|Names?|Data|Types?)$/.test(name),
            )
            .map(([name]) => [name, { type: "varchar" }]),
        );
      }
      if (type === "Opportunity" && Array.isArray(known.stage?.options))
        stages = known.stage.options.filter((entry): entry is string => typeof entry === "string" && entry !== "");
      const free = new Set(targetsOf(type));
      fields = Object.entries(known)
        .map(([name, field]) => ({ name, type: String(field?.type ?? "varchar") }))
        .filter((field) => mayChoose(type, field.name, field.type))
        .slice(0, 400)
        .map((field) => ({ ...field, suggested: suggest(type, field, free) }));
    }
    types.push({ type, state: "ok", total: first.total, fields });
  }
  const names = async (type: string): Promise<{ list: OldName[]; seen: boolean }> => {
    const list: OldName[] = [];
    try {
      for (let page = 0; page < 50; page++) {
        const found = await client.list(type, page * 100);
        for (const row of found.list)
          if (!["api", "system", "portal"].includes(String(row.type ?? "")))
            list.push({
              id: String(row.id),
              name: String(row.name ?? row.userName ?? row.id).slice(0, 200),
              ...(typeof row.emailAddress === "string" ? { email: row.emailAddress.toLowerCase() } : {}),
            });
        if (found.list.length < 100) break;
      }
      return { list, seen: true };
    } catch (error) {
      if (error instanceof EspoError && ["forbidden", "missing"].includes(error.code)) return { list: [], seen: false };
      throw error;
    }
  };
  const users = await names("User");
  const teams = await names("Team");
  return {
    ...{ at: new Date().toISOString(), types, users: users.list, teams: teams.list, seesUsers: users.seen },
    stages: stages.length ? stages : STAGES,
  };
}

async function clientOf(workspaceId: string): Promise<Espo> {
  const row = await workspaceDb(workspaceId).espoConnection.findFirst();
  if (!row) throw notFound("The connection");
  return espo({ address: row.address, key: readKey(row.key) });
}

/** Saves the connection only after the installation answered. */
export async function connect(by: CrmContext, input: z.infer<typeof connectInput>): Promise<void> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  const db = workspaceDb(workspaceId);
  const address = cleanAddress(input.address);
  const before = await db.espoConnection.findFirst();
  // A stored key never goes to another address than the one it was entered for.
  const key = input.key || (before?.address === address ? readKey(before.key) : "");
  if (!key) throw invalid("Enter the API key.", { key: "required" });
  await noRun(workspaceId);
  const found = await look(espo({ address, key })).catch(refused);
  const data = { address, key: encrypt(key, PURPOSE), found: json(found) };
  await workspaceTx(workspaceId, async (tx) => {
    // Another installation has other records under other ids.
    if (before && before.address !== address) await tx.espoRecord.deleteMany({ where: { workspaceId } });
    await tx.espoConnection.upsert({
      where: { workspaceId },
      create: { ...data, workspaceId },
      update: { ...data, ...(before?.address !== address ? { mapping: {} } : {}) },
    });
  });
}

export async function checkAgain(by: CrmContext): Promise<void> {
  requireSettings(by, "workspace");
  await noRun(by.workspaceId);
  const found = await look(await clientOf(by.workspaceId)).catch(refused);
  await workspaceDb(by.workspaceId).espoConnection.updateMany({ data: { found: json(found) } });
}

async function noRun(workspaceId: string): Promise<void> {
  if (await workspaceDb(workspaceId).espoRun.count({ where: { state: "running" } }))
    throw conflict("running", "It is working right now. Wait until it is done, or stop it.");
}

/** Forgets the key and the lists of names. What came over stays, and so does the memory of what it was there. */
export async function disconnect(by: CrmContext): Promise<void> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    await db.espoRun.deleteMany({ where: { workspaceId } });
    await db.espoConnection.deleteMany({ where: { workspaceId } });
  });
}

// ------------------------------------------------------------------------------------------------ Choices

const choices = z.record(z.string().max(200), z.string().max(200));
export const mappingInput = z.object({
  leaveOut: z.array(z.enum(OLD_TYPES)).optional(),
  fields: z.record(z.string().max(40), choices).optional(),
  users: choices.optional(),
  teams: choices.optional(),
  stages: choices.optional(),
});

type Here = {
  members: { id: string; name: string; email: string }[];
  teams: { id: string; name: string }[];
  stages: (StageRow & { label: string })[];
};
export async function here(db: Tx): Promise<Here> {
  const members = await db.membership.findMany({
    where: { deactivatedAt: null },
    select: { userId: true, user: { select: { name: true, email: true } } },
  });
  const pipelines = (await readPipelines(db)).filter((pipeline) => !pipeline.archived);
  return {
    members: members.map(({ userId, user }) => ({ id: userId, name: user.name, email: user.email.toLowerCase() })),
    teams: await db.team.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    stages: pipelines.flatMap((pipeline) =>
      pipeline.stages.map((stage) => ({ ...stage, label: `${pipeline.name}: ${stage.name}` })),
    ),
  };
}

const low = (text: string) => text.trim().toLowerCase();

/** What was chosen, and a suggestion where nothing was. "" stays "": somebody decided that. */
export function fill(found: Found, mapping: Mapping, ours: Here): Required<Mapping> {
  const pick = (chosen: Record<string, string> | undefined, id: string, guess: string | undefined, known: { id: string }[]) => {
    const value = chosen?.[id];
    if (value === "" || (value && known.some((entry) => entry.id === value))) return value;
    return guess ?? "";
  };
  const users = Object.fromEntries(
    found.users.map((user) => [
      user.id,
      pick(
        mapping.users,
        user.id,
        (
          ours.members.find((member) => member.email === user.email) ??
          ours.members.find((member) => low(member.name) === low(user.name))
        )?.id,
        ours.members,
      ),
    ]),
  );
  const teams = Object.fromEntries(
    found.teams.map((team) => [
      team.id,
      pick(mapping.teams, team.id, ours.teams.find((entry) => low(entry.name) === low(team.name))?.id, ours.teams),
    ]),
  );
  const stages = Object.fromEntries(
    found.stages.map((name) => {
      const outcome = /won/i.test(name) ? "WON" : /lost/i.test(name) ? "LOST" : null;
      const guess =
        ours.stages.find((stage) => low(stage.name) === low(name)) ?? ours.stages.find((stage) => stage.outcome === outcome);
      return [name, pick(mapping.stages, name, guess?.id, ours.stages)];
    }),
  );
  const fields = Object.fromEntries(
    found.types.flatMap(({ type, fields: all }) => {
      if (!isMapped(type)) return [];
      const allowed = new Set([...targetsOf(type), "keep", ""]);
      return [
        [
          type,
          Object.fromEntries(
            all.map((field) => {
              const chosen = mapping.fields?.[type]?.[field.name];
              return [field.name, chosen !== undefined && allowed.has(chosen) ? chosen : field.suggested];
            }),
          ),
        ],
      ];
    }),
  );
  return { leaveOut: mapping.leaveOut ?? [], fields, users, teams, stages };
}

export async function saveMapping(by: CrmContext, input: z.infer<typeof mappingInput>): Promise<void> {
  requireSettings(by, "workspace");
  await noRun(by.workspaceId);
  const db = workspaceDb(by.workspaceId);
  const row = await db.espoConnection.findFirst();
  if (!row) throw notFound("The connection");
  for (const [type, fields] of Object.entries(input.fields ?? {})) {
    if (!isMapped(type)) throw invalid("This kind of record does not exist.");
    const allowed = new Set(["", "keep", ...targetsOf(type)]);
    const seen = new Set<string>();
    for (const target of Object.values(fields)) {
      if (!allowed.has(target)) throw invalid("One of these fields does not exist for this kind of record.");
      if (target && target !== "keep" && seen.has(target)) throw invalid("Two fields point to the same field.");
      seen.add(target);
    }
  }
  const before = row.mapping as Mapping;
  const next = { ...before, ...input, fields: { ...before.fields, ...input.fields } };
  await db.espoConnection.updateMany({ data: { mapping: json(next) } });
}

// ------------------------------------------------------------------------------------------------ Runs

export const startInput = z.object({
  kind: z.enum(["trial", "import", "retry"]),
  /** Go on although some types may not be read. */
  without: z.boolean().optional(),
});

export async function startRun(by: CrmContext, input: z.infer<typeof startInput>): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  const run = await workspaceTx(workspaceId, async (db) => {
    await db.$queryRaw`SELECT "workspaceId" FROM "EspoConnection" WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const row = await db.espoConnection.findFirst();
    const found = row?.found as Found | null | undefined;
    if (!row || !found) throw notFound("The connection");
    if (await db.espoRun.count({ where: { state: "running" } }))
      throw conflict("running", "It is working right now. Wait until it is done, or stop it.");
    const leaveOut = (row.mapping as Mapping).leaveOut ?? [];
    const closed = found.types.filter((type) => type.state === "no_access" && !leaveOut.includes(type.type));
    if (closed.length && !input.without)
      throw conflict("no_access", "The API user may not read some kinds of record. Give it the rights, or go on without them.");
    let only: { type: string; id: string }[] | null = null;
    if (input.kind === "retry") {
      const last = await db.espoRun.findFirst({
        where: { kind: { in: ["import", "retry"] } },
        orderBy: { startedAt: "desc" },
        include: { problems: { orderBy: { id: "asc" } } },
      });
      only = (last?.problems ?? [])
        .filter((problem) => isOldType(problem.oldType))
        .map((problem) => ({ type: problem.oldType, id: problem.oldId }));
      if (!only.length) throw invalid("There is nothing to try again.");
      // In the order of the types, so that a person is there before their deal.
      only.sort((a, b) => OLD_TYPES.indexOf(a.type as OldType) - OLD_TYPES.indexOf(b.type as OldType));
    }
    const data = { workspaceId, kind: input.kind, startedById: by.access.userId, startedBy: by.actor.name };
    return db.espoRun.create({ data: { ...data, ...(only ? { only: json(only) } : {}) }, select: { id: true } });
  });
  await enqueue("moves.espo", { workspaceId, runId: run.id }, { attempts: 1 });
  return run;
}

/** Stops after the records that are being written, or goes on where it stopped. */
export async function changeRun(by: CrmContext, id: string, action: "stop" | "continue"): Promise<void> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    await db.$queryRaw`SELECT "workspaceId" FROM "EspoConnection" WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const run = await db.espoRun.findFirst({ where: { id } });
    if (!run) throw notFound("This run");
    if (action === "stop") {
      await db.espoRun.updateMany({ where: { id, state: "running" }, data: { state: "stopped", problem: null } });
      return;
    }
    if (run.state !== "stopped") throw conflict("not_stopped", "It is not stopped.");
    if (
      await db.espoRun.count({
        where: { OR: [{ state: "running" }, { startedAt: { gt: run.startedAt }, kind: { not: "trial" } }] },
      })
    )
      throw conflict("running", "Another run started after this one.");
    await db.espoRun.updateMany({ where: { id }, data: { state: "running", problem: null, beatAt: new Date() } });
  });
  if (action === "continue") await enqueue("moves.espo", { workspaceId, runId: id }, { attempts: 1 });
}

const SHOWN = 200;
export async function readEspo(by: CrmContext): Promise<EspoView> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId) as unknown as Tx;
  const row = await db.espoConnection.findFirst();
  const runs = await db.espoRun.findMany({
    orderBy: { startedAt: "desc" },
    take: 6,
    include: { _count: { select: { problems: true } } },
  });
  const ours = await here(db);
  const found = (row?.found as Found | null | undefined) ?? null;
  const views: RunView[] = [];
  for (const [index, run] of runs.entries()) {
    const problems =
      index < 2 ? await db.espoProblem.findMany({ where: { runId: run.id }, orderBy: { id: "asc" }, take: SHOWN }) : [];
    views.push({
      ...{ id: run.id, kind: run.kind as RunView["kind"], state: run.state as RunView["state"], problem: run.problem },
      ...{ now: nowOf(run), counts: run.counts as Counts, startedAt: run.startedAt.toISOString(), startedBy: run.startedBy },
      doneAt: run.doneAt?.toISOString() ?? null,
      problems: problems.map((entry) => ({ type: entry.oldType, id: entry.oldId, name: entry.name, reason: entry.reason })),
      problemTotal: run._count.problems,
      canRetry: false,
    });
  }
  const last = views.find((run) => run.kind !== "trial");
  if (last) last.canRetry = last.state !== "running" && last.problemTotal > 0;
  return {
    connection: row
      ? {
          ...{ address: row.address, keyHint: secretHint(readKey(row.key)), found },
          mapping: found ? fill(found, row.mapping as Mapping, ours) : {},
        }
      : null,
    runs: views,
    members: ours.members.map(({ id, name }) => ({ id, name })),
    teams: ours.teams,
    stages: ours.stages.map(({ id, label }) => ({ id, label })),
    targets: Object.fromEntries(
      (Object.keys(KIND_OF) as MappedType[]).map((type) => [type, targetsOf(type)]),
    ) as EspoView["targets"],
  };
}

const nowOf = (run: EspoRun): OldType | null =>
  run.state === "done"
    ? null
    : run.only
      ? (((run.only as { type: OldType }[])[run.offset] ?? null)?.type ?? null)
      : (OLD_TYPES[run.step] ?? null);

/** Every problem as a table, to work through beside the old software. */
export async function problemsOf(
  by: CrmContext,
  id: string,
): Promise<{ type: string; id: string; name: string; reason: string }[]> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  if (!(await db.espoRun.count({ where: { id } }))) throw notFound("This run");
  const all = await db.espoProblem.findMany({ where: { runId: id }, orderBy: { id: "asc" } });
  return all.map((entry) => ({ type: entry.oldType, id: entry.oldId, name: entry.name, reason: entry.reason }));
}

export async function clearEspo(now = new Date()): Promise<void> {
  const before = new Date(+now - KEEP_DAYS * DAY);
  await systemDb().espoRun.deleteMany({ where: { startedAt: { lt: before }, state: { not: "running" } } });
}
