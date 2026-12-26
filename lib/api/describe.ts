import { z } from "zod";
import { API_TYPES, API_VERSION, REQUEST_KEY_HEADER } from "@/lib/api/choices";
import { API_LIMITS } from "@/lib/api/keys";
import { RESOURCES } from "@/lib/api/resources";
import { eventChange, eventInput } from "@/lib/calendar/events";
import { taskChange, taskInput } from "@/lib/calendar/tasks";
import { offerChange, offerInput } from "@/lib/deals/offers";
import { DEFINITIONS, type FieldDef, type RecordDefinition } from "@/lib/records/definitions";
import { PAGE_SIZE } from "@/lib/records/engine";
import { noteInput } from "@/lib/records/timeline";

/**
 * The machine-readable description of the API (OpenAPI 3.1), built from the same definitions the screens and the
 * routes use. docs/openapi.json is a copy of it that a test compares, so a change to the API shows in a review.
 */

type Schema = Record<string, unknown>;
const text = { type: "string" };
const id = { type: "string", description: "The id of a record." };
const moment = { type: "string", format: "date-time" };
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: "null" }] });
const list = (items: Schema): Schema => ({ type: "array", items });

/** How a field of a record travels. Amounts are text, so no digit is lost on the way. */
function fieldSchema(field: FieldDef): Schema {
  switch (field.kind) {
    case "emails":
    case "phones":
    case "words":
    case "links":
      return list(field.kind === "links" ? id : text);
    case "multi":
      return list({ type: "string", enum: [...(field.options ?? [])] });
    case "flag":
      return { type: "boolean" };
    case "number":
      return nullable({ type: "integer" });
    case "decimal":
      return nullable({ type: "number" });
    case "money":
      return nullable({ type: "string", description: "An amount as text, for example 450000 or 450000.50" });
    case "day":
      return nullable({ type: "string", format: "date" });
    case "date":
      return nullable(moment);
    case "select":
      return nullable({ type: "string", enum: [...(field.options ?? [])] });
    case "stage":
    case "link":
      return nullable(id);
    default:
      return nullable(text);
  }
}

const who = {
  assignedToId: nullable({ ...id, description: "The person it is assigned to." }),
  teamIds: list(id),
  collaboratorIds: list(id),
};

/** What is read, and what may be sent: fields the app sets itself are only read. */
function recordSchemas(definition: RecordDefinition): { read: Schema; write: Schema } {
  const fields = definition.fields.filter((field) => field.name !== "name");
  const typed = (wanted: FieldDef[]) => Object.fromEntries(wanted.map((field) => [field.name, fieldSchema(field)]));
  const required = definition.fields.filter((field) => field.required && !field.hasDefault).map((field) => field.name);
  return {
    read: {
      type: "object",
      properties: { id, name: text, ...typed(fields), ...who, createdAt: moment, updatedAt: moment },
      required: ["id", "name", "createdAt", "updatedAt"],
    },
    write: {
      type: "object",
      description: required.length ? `To add one, send at least: ${required.join(", ")}.` : undefined,
      properties: { name: text, ...typed(fields.filter((field) => !field.readOnly && field.kind !== "stage")), ...who },
    },
  };
}

const input = (schema: z.ZodType): Schema => {
  const { $schema: _unused, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Schema;
  return rest;
};
const open: Schema = { type: "object", additionalProperties: true };

/** Offers, events, tasks and notes have their own input rules; what is read may gain fields over time. */
const OTHER: Record<
  string,
  { read: Schema; add: Schema; change: Schema; listQuery: { name: string; text: string; required?: true }[]; note?: string }
> = {
  offers: {
    read: open,
    add: input(offerInput.extend({ dealId: z.string() })),
    change: input(offerChange),
    listQuery: [{ name: "state", text: "open, decided or all. Without it: all." }],
    note: "Only a draft can be deleted.",
  },
  events: {
    read: open,
    add: input(eventInput),
    change: input(eventChange),
    listQuery: [
      { name: "from", text: "Start of the time asked for, with its offset. Up to three months.", required: true },
      { name: "to", text: "End of the time asked for, with its offset.", required: true },
    ],
    note: "Deleting cancels the event and tells its guests. It stays on record.",
  },
  tasks: {
    read: open,
    add: input(taskInput),
    change: input(taskChange),
    listQuery: [
      { name: "state", text: "open or done. Without it: open." },
      { name: "assignedToId", text: "Only tasks of this person." },
    ],
  },
  notes: {
    read: open,
    add: input(noteInput.pick({ text: true }).extend({ recordType: z.string(), recordId: z.string() })),
    change: input(noteInput.pick({ text: true })),
    listQuery: [
      { name: "recordType", text: "lead, contact, company, property, request or deal.", required: true },
      { name: "recordId", text: "The record the notes belong to.", required: true },
    ],
    note: "A key changes and deletes the notes it wrote.",
  },
};

const titleOf = (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const body = (schema: Schema) => ({ required: true, content: { "application/json": { schema } } });
const answer = (description: string, schema: Schema) => ({ description, content: { "application/json": { schema } } });
const ERRORS = [
  ["401", "NoKey", "The key is missing, unknown, withdrawn or past its end date."],
  ["403", "Refused", "The key may not do this."],
  ["404", "NotFound", "Not found, or the key may not see it."],
  ["422", "Invalid", "A field is wrong. `error.fields` names each field with its reason."],
  ["429", "TooMany", "Too many requests. `Retry-After` says when to try again."],
] as const;
const errors = Object.fromEntries(ERRORS.map(([status, name]) => [status, { $ref: `#/components/responses/${name}` }]));
const query = (name: string, description: string, required = false) => ({
  name,
  in: "query",
  required,
  description,
  schema: text,
});

export function describeApi(address: string): Record<string, unknown> {
  const schemas: Record<string, Schema> = {
    Error: {
      type: "object",
      required: ["error"],
      properties: {
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: { type: "string", description: "Stays the same across versions, for programs." },
            message: { type: "string", description: "For people. May be reworded." },
            fields: { type: "object", additionalProperties: text, description: "Field name and reason." },
            retryAfterSeconds: { type: "integer" },
          },
        },
      },
    },
    Deleted: { type: "object", properties: { id, deleted: { type: "boolean" } } },
  };
  const paths: Record<string, unknown> = {
    "/": {
      get: {
        summary: "What the key is called and what it may use",
        responses: {
          "200": answer("The key.", {
            type: "object",
            properties: {
              workspace: text,
              key: text,
              types: list({ type: "string", enum: [...API_TYPES] }),
              mayWrite: { type: "boolean" },
            },
          }),
          "401": errors["401"],
        },
      },
    },
  };

  for (const resource of RESOURCES) {
    const definition = Object.values(DEFINITIONS).find((one) => one.slug === resource.name);
    const one = titleOf(resource.type);
    const other = OTHER[resource.name];
    if (definition) {
      const { read, write } = recordSchemas(definition);
      schemas[one] = read;
      schemas[`${one}Input`] = write;
    } else {
      schemas[one] = other.read;
      schemas[`${one}Input`] = other.add;
      schemas[`${one}Change`] = other.change;
    }
    const filters = definition
      ? [
          query("q", "Words to search for."),
          query(
            "sort",
            `A field to sort by: ${definition.fields
              .filter((field) => field.sort)
              .map((field) => field.name)
              .join(", ")}.`,
          ),
          query("dir", "asc or desc."),
          ...definition.fields
            .filter((field) => field.filter)
            .map((field) => query(`f.${field.name}`, `Only records with this ${field.name}.`)),
          ...definition.fields
            .filter((field) => field.range)
            .flatMap((field) => [
              query(`f.${field.name}Min`, `Lowest ${field.name}.`),
              query(`f.${field.name}Max`, `Highest ${field.name}.`),
            ]),
          query("f.assignedToId", "A person's id, or none."),
        ]
      : other.listQuery.map((entry) => query(entry.name, entry.text, entry.required));
    const page = {
      type: "object",
      properties: { data: list(ref(one)), page: { type: "integer" }, pageSize: { type: "integer" }, total: { type: "integer" } },
    };
    paths[`/${resource.name}`] = {
      get: {
        summary: `List ${resource.name}`,
        parameters: [...filters, query("page", `Pages hold up to ${PAGE_SIZE} and start at 1.`)],
        responses: { "200": answer("A page.", page), ...errors },
      },
      post: {
        summary: `Add one of ${resource.name}`,
        parameters: [
          {
            name: REQUEST_KEY_HEADER,
            in: "header",
            required: false,
            description:
              "Your own id for this request. A repeat with the same id adds nothing and gets the first answer, for 24 hours.",
            schema: { type: "string", maxLength: 100 },
          },
        ],
        requestBody: body(ref(`${one}Input`)),
        responses: { "201": answer("What was added.", ref(one)), ...errors },
      },
    };
    const idParameter = { name: "id", in: "path", required: true, schema: text };
    paths[`/${resource.name}/{id}`] = {
      parameters: [idParameter],
      get: { summary: `Read one of ${resource.name}`, responses: { "200": answer("The record.", ref(one)), ...errors } },
      patch: {
        summary: `Change one of ${resource.name}`,
        description: "Send only the fields that change.",
        requestBody: body(ref(definition ? `${one}Input` : `${one}Change`)),
        responses: { "200": answer("The record after the change.", ref(one)), ...errors },
      },
      delete: {
        summary: `Delete one of ${resource.name}`,
        ...(other?.note ? { description: other.note } : {}),
        responses: { "200": answer("Done.", ref("Deleted")), ...errors },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "InvizoCRM API",
      version: API_VERSION,
      description: [
        "Reads and changes the records of one workspace. An admin makes a key in the Developers menu under API and chooses what it may use.",
        "Send the key with every request in the Authorization header, as Bearer and the key.",
        `Each key may send ${API_LIMITS.key} requests a minute, and all keys of a workspace together ${API_LIMITS.workspace}.`,
        "New fields may appear at any time. A field is removed or changes its meaning only with a new version in the address.",
      ].join(" "),
    },
    servers: [{ url: `${address}/api/${API_VERSION}` }],
    security: [{ key: [] }],
    paths,
    components: {
      securitySchemes: { key: { type: "http", scheme: "bearer" } },
      responses: Object.fromEntries(ERRORS.map(([, name, description]) => [name, answer(description, ref("Error"))])),
      schemas,
    },
  };
}
