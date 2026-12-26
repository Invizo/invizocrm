import { XMLParser, XMLValidator } from "fast-xml-parser";
import { unzipSync } from "fflate";
import { FeedError, nodesAt, textAt, type Format, type Mapping, type Raw } from "@/lib/listings/shape";
import { parseCsv } from "@/lib/records/import";

/** One file of a source, with a way to get at what lies beside it: photos in the same archive or folder. */
export type FeedFile = { name: string; bytes: Uint8Array; beside?: (name: string) => Promise<Uint8Array | null> };
export type Read = {
  format: Format;
  /** One entry per home, as the file has it. */
  entries: Raw[];
  /** The file says itself that it holds only what changed. */
  onlyChanges: boolean;
};

export const MOST_FEED_BYTES = 60_000_000;
export const MOST_HOMES = 20_000;
const MOST_PHOTO = 25_000_000;
const DATA_FILE = /\.(blm|xml|json|csv|txt|tsv)$/i;

const baseName = (path: string) => path.split(/[\\/]/).pop()!.toLowerCase();

/** Opens an archive only as far as needed: sizes are read before anything is unpacked. */
export function openFile(file: FeedFile): FeedFile {
  const [a, b] = file.bytes;
  if (a !== 0x50 || b !== 0x4b) return file;
  const unpack = (wanted: (name: string) => boolean, most: number) => {
    try {
      let taken = false;
      const found = unzipSync(file.bytes, {
        filter: ({ name, originalSize }) => {
          if (taken || !wanted(name)) return false;
          if (originalSize > most) throw new FeedError("too_large", baseName(name));
          return (taken = true);
        },
      });
      return Object.entries(found)[0] as [string, Uint8Array] | undefined;
    } catch (error) {
      throw error instanceof FeedError ? error : new FeedError("incomplete", file.name);
    }
  };
  const data = unpack((name) => DATA_FILE.test(name) && !name.startsWith("__MACOSX"), MOST_FEED_BYTES);
  if (!data) throw new FeedError("no_file", file.name);
  return {
    name: baseName(data[0]),
    bytes: data[1],
    beside: async (name) => unpack((entry) => baseName(entry) === baseName(name), MOST_PHOTO)?.[1] ?? null,
  };
}

function decode(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 200)).toString("latin1");
  const named = /^\s*(?:\xef\xbb\xbf)?<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1];
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  for (const label of [wide, named, "utf-8"])
    if (label)
      try {
        return new TextDecoder(label, { fatal: true }).decode(bytes);
      } catch {
        // An unknown name or a wrong one: the next try decides.
      }
  return new TextDecoder("windows-1252").decode(bytes);
}

// ------------------------------------------------------------------------------------------------ XML

const parser = new XMLParser({
  ...{ ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, parseAttributeValue: false },
  ...{ removeNSPrefix: true, trimValues: true, htmlEntities: true },
  processEntities: { enabled: true, maxTotalExpansions: 50_000_000, maxExpandedLength: MOST_FEED_BYTES },
});

function parseXml(text: string): Raw {
  // A file that brings its own names could blow itself up while being read. None of these formats needs that.
  if (/<!ENTITY/i.test(text)) throw new FeedError("unknown_format", "ENTITY");
  const valid = XMLValidator.validate(text, { allowBooleanAttributes: true });
  if (valid !== true) throw new FeedError("incomplete", `line ${valid.err.line}`);
  try {
    return parser.parse(text) as Raw;
  } catch {
    throw new FeedError("incomplete");
  }
}

const REAXML_KINDS = [
  ...(["residential", "rental", "holidayRental", "land", "rural"] as const),
  ...(["commercial", "commercialLand", "business"] as const),
];

function fromXml(tree: Raw, mapping: Mapping, wanted: Format): Read {
  const root = Object.keys(tree).find((name) => name !== "?xml") ?? "";
  const list = (at: string) => nodesAt(tree, at) as Raw[];
  if (wanted !== "custom") {
    if (root === "openimmo") {
      const entries = list("openimmo.anbieter").flatMap((office) =>
        (nodesAt(office, "immobilie") as Raw[]).map((home) => ({ ...home, "@@office": textAt(office, "firma") })),
      );
      return { format: "openimmo", entries, onlyChanges: /teil/i.test(textAt(tree, "openimmo.uebertragung.@umfang")) };
    }
    if (root === "propertyList" || REAXML_KINDS.some((kind) => kind === root)) {
      const at = root === "propertyList" ? "propertyList." : "";
      const entries = REAXML_KINDS.flatMap((kind) => list(`${at}${kind}`).map((home) => ({ ...home, "@@kind": kind })));
      return { format: "reaxml", entries, onlyChanges: false };
    }
    const inside = (tree[root] ?? {}) as Raw;
    if (root === "kyero" || "kyero" in inside) return { format: "kyero", entries: list(`${root}.property`), onlyChanges: false };
  }
  if (!mapping.list) return { format: "custom", entries: [], onlyChanges: false };
  return { format: "custom", entries: list(mapping.list), onlyChanges: false };
}

// ------------------------------------------------------------------------------------------------ BLM

/** A table with marks of its own: a head that names them, a line of columns, and rows between #DATA# and #END#. */
function parseBlm(text: string): Raw[] {
  const section = (name: string) => {
    const start = text.search(new RegExp(`#${name}#`, "i"));
    if (start < 0) return null;
    const from = start + name.length + 2;
    const next = text.slice(from).search(/#(DEFINITION|DATA|END)#/i);
    return next < 0 ? null : text.slice(from, from + next);
  };
  const [head, definition, data] = [section("HEADER"), section("DEFINITION"), section("DATA")];
  // Without its last line the file broke off on the way.
  if (head === null || definition === null || data === null) throw new FeedError("incomplete");
  const mark = (name: string, usual: string) => new RegExp(`^\\s*${name}\\s*:\\s*'(.)'`, "im").exec(head)?.[1] ?? usual;
  const [field, row] = [mark("EOF", "^"), mark("EOR", "~")];
  const cells = (line: string) => line.split(field);
  const columns = cells(definition.split(row)[0].trim()).map((name) => name.trim().toUpperCase());
  while (columns.at(-1) === "") columns.pop();
  if (!columns.includes("AGENT_REF")) throw new FeedError("incomplete", "AGENT_REF");
  return data
    .split(row)
    .map((line) => line.replace(/^[\r\n]+/, ""))
    .filter((line) => line.trim())
    .map((line, i) => {
      const values = cells(line);
      if (values.length < columns.length) throw new FeedError("incomplete", `row ${i + 1}`);
      return Object.fromEntries(columns.map((name, at) => [name, values[at].trim()]).filter(([, value]) => value));
    });
}

// ------------------------------------------------------------------------------------------------ Any other file

function parseTable(text: string): Raw[] {
  const [headers = [], ...rows] = parseCsv(text);
  if (headers.length < 2) throw new FeedError("unknown_format");
  // The last line of a file that broke off has fewer cells than the others.
  if (rows.length && rows.at(-1)!.length < headers.length) throw new FeedError("incomplete", `row ${rows.length + 1}`);
  // A dot leads one level down in a path, so a column name must not hold one.
  const names = headers.map((name, i) => name.trim().replaceAll(".", " ") || `column ${i + 1}`);
  return rows.map((row) => Object.fromEntries(names.map((name, i) => [name, (row[i] ?? "").trim()])));
}

function parseJson(text: string): Raw | Raw[] {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, "")) as Raw | Raw[];
  } catch {
    throw new FeedError("incomplete");
  }
}

/** Reads a file into its homes. A file that is not whole throws, so nothing is ever taken from half a file. */
export function readFile(file: FeedFile, wanted: Format, mapping: Mapping): Read {
  const text = decode(file.bytes);
  const start = text
    .slice(0, 2000)
    .replace(/^\uFEFF/, "")
    .trimStart();
  const read = (): Read => {
    if (/^#HEADER#/i.test(start)) return { format: "blm", entries: parseBlm(text), onlyChanges: false };
    if (start.startsWith("<")) return fromXml(parseXml(text), mapping, wanted);
    if (/^[[{]/.test(start)) {
      const tree = parseJson(text);
      const list = Array.isArray(tree) ? tree : mapping.list ? (nodesAt(tree, mapping.list) as Raw[]) : [];
      return { format: "custom", entries: list, onlyChanges: false };
    }
    return { format: "custom", entries: parseTable(text), onlyChanges: false };
  };
  const done = read();
  if (done.entries.length > MOST_HOMES) throw new FeedError("too_large", String(done.entries.length));
  return { ...done, entries: done.entries.filter((entry) => entry && typeof entry === "object") };
}

export type Layout = {
  /** Places in the file that hold a list, the longest first. */
  lists: { at: string; count: number }[];
  /** The fields of one home with examples. */
  fields: { at: string; examples: string[] }[];
};

/** What a file of an own layout offers, for the admin to match. */
export function layoutOf(file: FeedFile, list?: string): Layout {
  const text = decode(file.bytes);
  const start = text.trimStart();
  const tree = start.startsWith("<") ? parseXml(text) : /^[[{]/.test(start) ? parseJson(text) : parseTable(text);
  const lists: Layout["lists"] = [];
  const look = (node: unknown, at: string, depth: number) => {
    if (depth > 6 || !node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [name, value] of Object.entries(node)) {
      const here = at ? `${at}.${name}` : name;
      if (Array.isArray(value) && value.some((one) => one && typeof one === "object"))
        lists.push({ at: here, count: value.length });
      // The first entry of a list may hold lists of its own, such as offices with their homes.
      look(Array.isArray(value) ? value[0] : value, here, depth + 1);
    }
  };
  if (!Array.isArray(tree)) look(tree, "", 0);
  // A file with a single home has no list yet: whatever holds the most fields is offered.
  if (!Array.isArray(tree) && !lists.length) {
    const single = (node: Raw, at: string, depth: number): void => {
      for (const [name, value] of Object.entries(node))
        if (depth < 4 && value && typeof value === "object") {
          const here = at ? `${at}.${name}` : name;
          if (Object.keys(value).length > 3) lists.push({ at: here, count: 1 });
          single(value as Raw, here, depth + 1);
        }
    };
    single(tree, "", 0);
  }
  lists.sort((a, b) => b.count - a.count);
  const homes = (Array.isArray(tree) ? tree : nodesAt(tree, list || lists[0]?.at || "")).slice(0, 40) as Raw[];
  const examples = new Map<string, Set<string>>();
  const walk = (node: unknown, at: string, depth: number) => {
    if (node === null || node === undefined || depth > 6 || examples.size > 400) return;
    if (Array.isArray(node)) return node.slice(0, 5).forEach((one) => walk(one, at, depth));
    if (typeof node === "object") {
      for (const [name, value] of Object.entries(node))
        walk(value, name === "#text" ? at : at ? `${at}.${name}` : name, depth + 1);
      return;
    }
    const value = String(node).trim();
    const found = examples.get(at) ?? examples.set(at, new Set()).get(at)!;
    if (value && found.size < 3) found.add(value.slice(0, 80));
  };
  homes.forEach((home) => walk(home, "", 0));
  return { lists: lists.slice(0, 20), fields: [...examples].map(([at, found]) => ({ at, examples: [...found] })) };
}

const GUESS: [string, RegExp][] = [
  ["listingNumber", /ref|listing.?(no|num|id)|number|code/i],
  ["status", /status|state$/i],
  ["purpose", /purpose|transaction|sale.?or|for.?sale|offer.?type/i],
  ["type", /type|category|kind/i],
  ["name", /street|address/i],
  ["price", /price|amount|rent$/i],
  ["currency", /currency/i],
  ["area", /area.?name|district|suburb|neighbou?rhood|region/i],
  ["city", /city|town/i],
  ["postalCode", /post.?(al)?.?code|zip/i],
  ["bedrooms", /bed/i],
  ["bathrooms", /bath/i],
  ["interiorSize", /interior|living|built|floor.?area|size/i],
  ["lotSize", /plot|lot|land/i],
  ["yearBuilt", /year/i],
  ["energyRating", /energy|epc/i],
  ["features", /feature|amenit/i],
  ["description", /desc|remarks|text/i],
  ["latitude", /lat/i],
  ["longitude", /lon|lng/i],
  ["photos", /photo|image|picture|media/i],
  ["office", /office|agency/i],
];

/** A first matching by name. The admin sees it with examples and corrects it. */
export function guessFields(layout: Layout): Mapping {
  const free = new Set(layout.fields.filter((field) => field.examples.length).map((field) => field.at));
  const fields: Record<string, string> = {};
  const id = [...free].find((at) => /(^|[._@ ])(id|key|uuid|reference|ref)$/i.test(at));
  for (const [field, pattern] of GUESS) {
    const found = [...free].find((at) => pattern.test(at.split(".").at(-1)!)) ?? [...free].find((at) => pattern.test(at));
    if (!found) continue;
    fields[field] = found;
    free.delete(found);
  }
  return { list: layout.lists[0]?.at, id: id ?? fields.listingNumber, fields, values: {}, always: {} } as Mapping;
}
