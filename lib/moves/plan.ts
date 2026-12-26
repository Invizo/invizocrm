import { randomUUID } from "node:crypto";
import type { MoveFile } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { readPipelines } from "@/lib/deals/pipelines";
import { definitionOfKind, LINKS, MOVE_KINDS, recordFields, type MoveKind } from "@/lib/moves/fields";
import type { By } from "@/lib/records/engine";
import { checkRecord, checkValue } from "@/lib/records/values";

/** Works out what a move would write. The trial shows it, and the move writes exactly this. */

export type Refused = { fileId: string; kind: MoveKind; row: number; reason: string };
export type Missing = { kind: MoveKind; row: number; name: string; link: string; number: string };
export type MoveReport = {
  kinds: { kind: MoveKind; rows: number; create: number; known: number; refused: number }[];
  refused: Refused[];
  refusedTotal: number;
  /** Records that point to something no file holds. An empty number: the file names nobody. */
  missing: Missing[];
  missingTotal: number;
  /** Kinds of files that others point to and that were not added. */
  waitingFor: MoveKind[];
  stages: { name: string; count: number; stageId: string | null }[];
  /** Agents of the earlier software who are not in this team. */
  agents: string[];
  consents: number;
  /** Marked as subscribed without the wording or the day, so nothing is recorded. */
  subscribedOnly: number;
  optOuts: number;
};

export type NewRecord = {
  kind: MoveKind;
  oldId: string | null;
  product: string;
  values: Record<string, unknown> & { id: string };
  contactIds: string[];
  kept: string | null;
};
export type Permission = {
  kind: "contacts" | "leads";
  id: string;
  name: string;
  addresses: { email: string[]; phone: string[] };
  optOutEmail: boolean;
  optOutCalls: boolean;
  agreed: { wording: string; on: Date } | null;
};
export type NewNote = { recordType: string; recordId: string; authorName: string; text: string; createdAt: Date };
export type Plan = { report: MoveReport; refused: Refused[]; records: NewRecord[]; notes: NewNote[]; people: Permission[] };

const YES = new Set(["1", "true", "yes", "y", "x", "subscribed", "opted in", "opted out", "unsubscribed"]);
const says = (cell: string) => YES.has(cell.trim().toLowerCase());
const newId = () => `m${randomUUID().replace(/-/g, "")}`;
const low = (text: string) => text.trim().toLowerCase();
const isoDay = (text: string): Date | null => {
  const found = /^\d{4}-\d{2}-\d{2}/.exec(text.trim());
  const date = found && new Date(`${found[0]}T00:00:00Z`);
  return date && !Number.isNaN(+date) && date.toISOString().startsWith(found[0]) ? date : null;
};
const moment = (text: string): Date | null => {
  const day = isoDay(text);
  if (!day) return null;
  const time = /[T ](\d{2}):(\d{2})/.exec(text);
  return time ? new Date(+day + (Number(time[1]) * 60 + Number(time[2])) * 60_000) : day;
};

export type Settings = { skipKnown: boolean; withoutLinks: boolean; stages: Record<string, string> };

export async function planMove(db: Tx, by: By, files: MoveFile[], settings: Settings, now = new Date()): Promise<Plan> {
  const report: MoveReport = {
    ...{ kinds: [], refused: [], refusedTotal: 0, missing: [], missingTotal: 0, waitingFor: [], stages: [], agents: [] },
    ...{ consents: 0, subscribedOnly: 0, optOuts: 0 },
  };
  const plan: Plan = { report, refused: [], records: [], notes: [], people: [] };
  const { country, currency } = by.workspace;
  const added = new Set(files.map((file) => file.kind));
  const waiting = new Set<MoveKind>();
  const strangers = new Set<string>();

  const members = await db.membership.findMany({
    where: { deactivatedAt: null },
    select: { userId: true, defaultTeamId: true, user: { select: { name: true, email: true } } },
  });
  const agentOf = (typed: string | undefined) => {
    const wanted = low(typed ?? "");
    const found = wanted ? members.filter(({ user }) => low(user.email) === wanted || low(user.name) === wanted) : [];
    if (wanted && found.length !== 1) strangers.add(typed!.trim());
    const one = found.length === 1 ? found[0] : members.find((member) => member.userId === by.access.userId);
    return { userId: one?.userId ?? by.access.userId, teamIds: one?.defaultTeamId ? [one.defaultTeamId] : [] };
  };

  const stages = (await readPipelines(db)).filter((pipeline) => !pipeline.archived).flatMap((pipeline) => pipeline.stages);
  const stageNames = new Map<string, { name: string; count: number; stageId: string | null }>();
  const stageOf = (typed: string) => {
    const known = stageNames.get(low(typed)) ?? {
      ...{ name: typed.trim(), count: 0 },
      stageId:
        stages.find((stage) => stage.id === settings.stages[typed.trim()])?.id ??
        stages.find((stage) => low(stage.name) === low(typed))?.id ??
        null,
    };
    known.count++;
    stageNames.set(low(typed), known);
    return stages.find((stage) => stage.id === known.stageId) ?? null;
  };

  // What came over before and was not undone, so that a second move adds only what is new.
  const products = [...new Set(files.map((file) => file.product))].filter((product) => product !== "table");
  const earlier = new Map(
    (
      await db.moveRecord.findMany({
        where: { product: { in: products }, oldId: { not: null }, move: { state: "done" } },
        select: { product: true, recordType: true, oldId: true, recordId: true },
      })
    ).map((entry) => [`${entry.product} ${entry.recordType} ${entry.oldId}`, entry.recordId]),
  );
  const alive = await stillThere(db, [...earlier.values()]);

  type Target = { type: string; id: string };
  const ids = new Map<MoveKind, Map<string, Target>>(MOVE_KINDS.map((kind) => [kind, new Map()]));
  const names = new Map<string, string>();
  const known = settings.skipKnown ? await knownRecords(db) : null;

  for (const kind of MOVE_KINDS) {
    const definition = definitionOfKind(kind);
    const sum = { kind, rows: 0, create: 0, known: 0, refused: 0 };
    for (const file of files.filter((entry) => entry.kind === kind)) {
      const matching = file.matching as (string | null)[];
      const rows = file.rows as string[][];
      const allowed = new Set(recordFields(kind));
      for (const [index, cells] of rows.entries()) {
        if (!cells.some((cell) => cell.trim())) continue;
        sum.rows++;
        const row = index + 2;
        const input: Record<string, string | string[]> = {};
        const more: Record<string, string[]> = {};
        const keep: string[] = [];
        matching.forEach((field, column) => {
          const cell = (cells[column] ?? "").trim();
          if (!field || !cell) return;
          if (field === "keep") keep.push(`${file.headers[column]}: ${cell}`);
          else if (allowed.has(field)) input[field] = cell;
          else (more[field] ??= []).push(cell);
        });
        const refuse = (reason: string) => {
          sum.refused++;
          plan.refused.push({ fileId: file.id, kind, row, reason });
        };
        const problems: string[] = [];
        const linked = (field: string, name: string): Target[] => {
          const wanted = (more[field] ?? []).flatMap((cell) => cell.split(/[;,]/)).map((part) => part.trim());
          const target = LINKS[field];
          return [...new Set(wanted.filter(Boolean))].flatMap((number) => {
            const places = target ? [target] : MOVE_KINDS;
            const found = places.map((place) => ids.get(place)!.get(number)).find(Boolean);
            if (found) return [found];
            if (target && !added.has(target)) waiting.add(target);
            else if (!target && !files.some((entry) => entry.kind !== "notes")) waiting.add("contacts");
            plan.report.missing.push({ kind, row, name, link: field, number });
            return [];
          });
        };

        if (!definition) {
          const text = more.text
            ?.join("\n")
            .replace(/<br\s*\/?>|<\/p>/gi, "\n")
            .replace(/<[^>]+>/g, "")
            .trim();
          const subjects = Object.keys(LINKS)
            .filter((field) => field.startsWith("about"))
            .flatMap((field) => linked(field, (text ?? "").slice(0, 60)));
          if (!text) refuse("The note has no text.");
          else if (!subjects.length) refuse("The record this note belongs to is not in the files.");
          else {
            sum.create++;
            for (const subject of subjects)
              plan.notes.push({
                ...{ recordType: subject.type, recordId: subject.id, text: text.slice(0, 10_000) },
                authorName: more.author?.[0]?.slice(0, 200) ?? by.actor.name,
                createdAt: moment(more.writtenOn?.[0] ?? "") ?? now,
              });
          }
          continue;
        }

        const label = String(input.name ?? [more.firstName?.[0], more.lastName?.[0]].filter(Boolean).join(" ")).trim();
        if (label) input.name = label;
        const oldId = more.oldId?.[0] ?? null;
        const links = {
          companies: linked("company", label),
          owners: linked("owner", label),
          contacts: linked("contact", label),
          property: linked("property", label)[0] ?? null,
        };
        if (kind === "properties" && matching.includes("owner") && !more.owner)
          plan.report.missing.push({ kind, row, name: label, link: "owner", number: "" });
        if (kind === "deals" && !input.name)
          input.name = names.get(links.property?.id ?? "") ?? names.get(links.contacts[0]?.id ?? "") ?? "";

        for (const field of definition.fields) {
          const cell = input[field.name];
          if (typeof cell !== "string" || !field.options) continue;
          const pick = (part: string) =>
            field.options!.find((option) => low(option) === low(part).replace(/\s+/g, "_")) ?? part.trim();
          input[field.name] = field.kind === "multi" ? cell.split(/[,;]/).map(pick) : pick(cell);
        }
        const { values, errors } = checkRecord(definition, input, country);
        problems.push(...Object.values(errors));
        if (!input.name) problems.unshift("The name is missing.");
        // Not asked when somebody adds a record by hand, but known for what comes from elsewhere.
        for (const field of definition.fields)
          if ((field.later || field.name === "lostReason") && input[field.name]) {
            const checked = checkValue({ ...field, readOnly: false }, input[field.name], country);
            if ("error" in checked) problems.push(checked.error);
            else values[field.name] = checked.value;
          }
        const stage = kind === "deals" ? stageOf(more.stage?.[0] ?? "") : null;
        if (kind === "deals" && !stage)
          problems.push(more.stage ? `Choose a stage for "${more.stage[0].slice(0, 80)}".` : "The stage is missing.");
        if (problems.length) {
          refuse([...new Set(problems)].join(" "));
          continue;
        }
        for (const [field, value] of Object.entries(values)) if (value === null) delete values[field];

        const type = definition.type;
        const emails = [values.email, ...((values.emails as string[]) ?? [])].filter(Boolean) as string[];
        const phones = [values.phone, ...((values.phones as string[]) ?? [])].filter(Boolean) as string[];
        const before = earlier.get(`${file.product} ${type} ${oldId}`);
        const keys = [...emails, ...phones].map((value) => `${type} ${value}`);
        if (kind === "companies") keys.push(`company ${low(String(values.name))}`);
        if (kind === "properties" && values.listingNumber) keys.push(`property ${low(String(values.listingNumber))}`);
        const same = (before && alive.has(before) ? before : null) ?? keys.map((key) => known?.get(key)).find(Boolean) ?? null;
        const id = same ?? newId();
        const target = { type, id };
        if (oldId) ids.get(kind)!.set(oldId, target);
        names.set(id, String(values.name));
        if (kind === "contacts" || kind === "leads") {
          const wording = more.agreedWording?.[0];
          const on = moment(more.agreedOn?.[0] ?? "");
          const agreed = more.agreed ? says(more.agreed[0]) : Boolean(wording && on);
          const person: Permission = {
            ...{ kind, id, name: String(values.name), addresses: { email: emails, phone: phones } },
            optOutEmail: Boolean(more.optOutEmail && says(more.optOutEmail[0])),
            optOutCalls: Boolean(more.optOutCalls && says(more.optOutCalls[0])),
            agreed:
              !(more.optOutEmail && says(more.optOutEmail[0])) && agreed && wording && on && on <= now
                ? { wording: wording.slice(0, 2000), on }
                : null,
          };
          if (person.optOutEmail || person.optOutCalls) report.optOuts++;
          else if (person.agreed) report.consents++;
          else if (agreed) report.subscribedOnly++;
          if (person.optOutEmail || person.optOutCalls || person.agreed) plan.people.push(person);
        }
        if (same) {
          sum.known++;
          continue;
        }
        keys.forEach((key) => known?.set(key, id));
        const agent = agentOf(more.agent?.[0]);
        sum.create++;
        plan.records.push({
          ...{ kind, oldId, product: file.product, contactIds: links.contacts.map((entry) => entry.id) },
          kept: keep.length ? keep.join("\n").slice(0, 10_000) : null,
          values: {
            ...((kind === "properties" || kind === "deals") && { currency }),
            ...((kind === "leads" || kind === "deals") && { source: "import" }),
            ...values,
            ...(kind === "contacts" && { companyIds: links.companies.map((entry) => entry.id) }),
            ...(kind === "properties" && { ownerIds: links.owners.map((entry) => entry.id) }),
            ...(stage && {
              ...{ stageId: stage.id, stageSince: now, propertyId: links.property?.id ?? null },
              ...(stage.outcome !== "OPEN" && { closedOn: values.closeOn ?? now }),
              ...(stage.outcome === "WON" && { finalPrice: values.value ?? null }),
              ...(stage.outcome === "LOST" && { lostReason: values.lostReason ?? "Not known from the earlier software" }),
            }),
            id,
            workspaceId: by.workspaceId,
            assignedToId: agent.userId,
            createdById: by.access.userId,
            teamIds: agent.teamIds,
            // Both times equal, so a later change is recognised when the move is undone.
            createdAt: now,
            updatedAt: now,
          },
        });
      }
    }
    if (sum.rows) report.kinds.push(sum);
  }
  report.missingTotal = report.missing.length;
  report.missing = report.missing.slice(0, 200);
  report.refusedTotal = plan.refused.length;
  report.refused = plan.refused.slice(0, 200);
  report.waitingFor = [...waiting];
  report.stages = [...stageNames.values()].filter((stage) => stage.name);
  report.agents = [...strangers].slice(0, 50);
  return plan;
}

/** People by address, companies by name and homes by listing number, as they are in the workspace now. */
async function knownRecords(db: Tx): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const note = (type: string, id: string, keys: (string | null)[]) =>
    keys.forEach((key) => key && !found.has(`${type} ${key}`) && found.set(`${type} ${key}`, id));
  const contacts = await db.contact.findMany({ where: { erasedAt: null }, select: { id: true, emails: true, phones: true } });
  for (const row of contacts) note("contact", row.id, [...row.emails, ...row.phones]);
  const leads = await db.lead.findMany({ where: { erasedAt: null }, select: { id: true, email: true, phone: true } });
  for (const row of leads) note("lead", row.id, [row.email, row.phone]);
  for (const row of await db.company.findMany({ select: { id: true, name: true, emails: true, phones: true } }))
    note("company", row.id, [low(row.name), ...row.emails, ...row.phones]);
  const homes = await db.property.findMany({
    where: { listingNumber: { not: null } },
    select: { id: true, listingNumber: true },
  });
  for (const row of homes) note("property", row.id, [low(row.listingNumber!)]);
  return found;
}

async function stillThere(db: Tx, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const query = { where: { id: { in: ids } }, select: { id: true } };
  const found = [
    await db.contact.findMany(query),
    await db.lead.findMany(query),
    await db.company.findMany(query),
    await db.property.findMany(query),
    await db.deal.findMany(query),
  ];
  return new Set(found.flat().map((row) => row.id));
}
