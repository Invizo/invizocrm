import { Prisma } from "@prisma/client";

/**
 * Which tables belong to a workspace, read from the schema, so a new table is part of every export without being
 * listed anywhere. Keys, passwords and tokens never leave: a table that cannot do without one stays behind whole.
 */

type Model = Prisma.DMMF.Model;
const SECRET = /encrypted$|^secret$|secret$|hash$|^hooktoken$|^token$|accesstoken|refreshtoken|password$|^payload$/i;
/** Belongs to this installation or to the moment, and means nothing elsewhere. */
const STAYS = new Set([
  ...["Session", "SignInEntry", "Invitation", "FailedJob", "ServiceHealth", "Notification", "AppConnection", "AppCall"],
  ...[
    "ApiKey",
    "ApiCall",
    "ApiRequestKey",
    "AppAccess",
    "CompanySignIn",
    "MailService",
    "ChannelAccount",
    "ChannelNotice",
    "EventLink",
    "EventReminder",
    "RuleRun",
    "RuleSignal",
  ],
  ...["SupportTyping", "SupportEarlyTyping", "SupportPresence", "SupportNotificationState", "SupportEventDelivery"],
  ...["BotActionRun"],
  // Copies of what comes from outside; the source, the mailbox or the calendar still has it.
  ...[
    "OutgoingFeed",
    "ListingSource",
    "ListingItem",
    "ListingRun",
    "OutsideAccount",
    "Mailbox",
    "MailMessage",
    "MailThread",
    "MailDraft",
  ],
  ...["OutsideCalendar", "BusyTime", "EventCopy"],
  // Files of the earlier software, and which records came from them; the records themselves are in the export.
  ...["Move", "MoveFile", "MoveRecord"],
]);

const models = Prisma.dmmf.datamodel.models;
const isSecret = (field: Prisma.DMMF.Field) => field.kind === "scalar" && SECRET.test(field.name);
const belongs = (model: Model) => model.fields.some((field) => field.name === "workspaceId");
const parentsOf = (model: Model) =>
  model.fields.filter((field) => field.relationFromFields?.length && field.type !== model.name).map((field) => field.type);

/** Every table of the export, parents before children, so it can be written back in this order. */
export function exportTables(): Model[] {
  const wanted = new Map(
    models
      .filter((model) => belongs(model) && !STAYS.has(model.name))
      .filter((model) => !model.fields.some((field) => field.isRequired && isSecret(field)))
      .map((model) => [model.name, model]),
  );
  const sorted: Model[] = [];
  const visit = (model: Model) => {
    if (sorted.includes(model)) return;
    for (const parent of parentsOf(model)) if (wanted.has(parent)) visit(wanted.get(parent)!);
    if (!sorted.includes(model)) sorted.push(model);
  };
  wanted.forEach(visit);
  return sorted;
}

export const columnsOf = (model: Model) =>
  model.fields.filter((field) => field.kind !== "object" && field.kind !== "unsupported");
/** Columns that are left out, because they hold a key. */
export const secretsOf = (model: Model) =>
  columnsOf(model)
    .filter(isSecret)
    .map((field) => field.name);
export const modelOf = (name: string): Model => models.find((model) => model.name === name)!;
/** The property of the database client for a table. */
export const delegateOf = (name: string) => name[0].toLowerCase() + name.slice(1);
/** Tables the export leaves behind on purpose, for the note in the file. */
export const leftBehind = (): string[] => {
  const taken = new Set(exportTables().map((model) => model.name));
  return models.filter((model) => belongs(model) && !taken.has(model.name)).map((model) => model.name);
};
/** Columns that point to a row of the same table, filled in after all rows are there. */
export const selfColumns = (model: Model) =>
  model.fields
    .filter((field) => field.type === model.name && field.relationFromFields?.length)
    .flatMap((field) => field.relationFromFields!);
