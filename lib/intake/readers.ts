import { XMLParser } from "fast-xml-parser";
import { z } from "zod";

/** An enquiry as it arrived. Kept unchanged, whatever a reader makes of it. */
export type Original = { text: string; html?: string; xml?: string; json?: unknown; files?: string[] };
export type Found = {
  name: string;
  email: string | null;
  phone: string | null;
  message: string | null;
  /** How the portal calls the home. */
  reference: string | null;
};
/** Why nobody could read it. Each has a text `reason_<name>` in messages/en/intake. */
export type Unread = "unknown_layout" | "no_name" | "no_contact" | "two_values" | "not_accepted" | "failed";
export type Reading = { reader: string; found: Found } | { reason: Unread };

const clean = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? String(value)
        .replace(/[\u00a0\u200b\ufeff]/g, " ")
        .trim()
    : "";
const emailIn = (value: string) => value.match(/[^\s<>()"',;:]+@[^\s<>()"',;:]+\.[a-z]{2,}/i)?.[0].toLowerCase() ?? null;
const phoneIn = (value: string) => {
  const found = value.match(/\+?[\d(][\d\s().\-/]{5,24}\d/)?.[0] ?? "";
  const digits = found.replace(/\D/g, "").length;
  return digits >= 6 && digits <= 15 ? found.trim() : null;
};

function finish(reader: string, raw: Record<keyof Found, string>): Reading {
  const found: Found = {
    name: raw.name.slice(0, 200),
    email: emailIn(raw.email),
    phone: phoneIn(raw.phone),
    message: raw.message.slice(0, 5000) || null,
    reference: raw.reference.slice(0, 100) || null,
  };
  if (!found.name) return { reason: "no_name" };
  if (!found.email && !found.phone) return { reason: "no_contact" };
  return { reader, found };
}

// ------------------------------------------------------------------------------------------------ OpenImmo feedback

type Tree = Record<string, unknown>;
const xml = new XMLParser({
  ...{ ignoreAttributes: true, parseTagValue: false, removeNSPrefix: true, trimValues: true },
  // Names of its own stay as written: a document cannot make the reader expand anything.
  processEntities: { enabled: true, maxTotalExpansions: 1000 },
});
const treesNamed = (tree: unknown, name: string): Tree[] => {
  if (!tree || typeof tree !== "object") return [];
  return Object.entries(tree).flatMap(([key, value]) =>
    key.toLowerCase() === name ? ([value].flat() as Tree[]) : [value].flat().flatMap((entry) => treesNamed(entry, name)),
  );
};
const valueOf = (tree: Tree, ...names: string[]) => {
  for (const [key, value] of Object.entries(tree ?? {}))
    if (names.includes(key.toLowerCase()) && clean(value)) return clean(value);
  return "";
};

/** The return message of the OpenImmo standard. One file may hold several people. */
export function readFeedback(text: string): Reading[] {
  let tree: unknown;
  try {
    tree = xml.parse(text);
  } catch {
    return [{ reason: "unknown_layout" }];
  }
  const homes = treesNamed(tree, "objekt");
  const readings = homes.flatMap((home) =>
    treesNamed(home, "interessent").map((person) =>
      finish("openimmo_feedback", {
        name:
          [valueOf(person, "vorname"), valueOf(person, "nachname", "name")].filter(Boolean).join(" ") || valueOf(person, "firma"),
        email: valueOf(person, "email"),
        phone: valueOf(person, "tel", "telefon") || valueOf(person, "mobil"),
        message: [valueOf(person, "anfrage"), valueOf(person, "bevorzugt")].filter(Boolean).join("\n"),
        reference: valueOf(home, "oobj_id", "openimmo_obid") || valueOf(home, "portal_obj_id"),
      }),
    ),
  );
  return readings.length ? readings : [{ reason: "unknown_layout" }];
}

// ------------------------------------------------------------------------------------------------ Emails with labels

type Part = keyof Found | "first" | "last";
/** What the lines of an enquiry are called, in the languages portals write in. Data, not a choice of countries. */
const LABELS: Record<Part, string[]> = {
  name: [
    ...["name", "full name", "your name", "contact name", "customer name", "client name", "enquirer", "sender name"],
    ...["nombre", "nombre completo", "nom", "nom complet", "nome", "nome completo", "naam", "vollständiger name"],
  ],
  first: ["first name", "vorname", "prénom", "nombre de pila", "nome próprio", "voornaam"],
  last: ["last name", "surname", "family name", "nachname", "nom de famille", "apellidos", "apellido", "cognome", "achternaam"],
  email: [
    ...["email", "e-mail", "email address", "e-mail address", "your email", "contact email", "mail", "e-mail-adresse"],
    ...["correo", "correo electrónico", "adresse email", "adresse e-mail", "courriel", "indirizzo email", "e-mailadres"],
  ],
  phone: [
    ...["phone", "telephone", "tel", "phone number", "telephone number", "mobile", "mobile number", "contact number", "cell"],
    ...["telefon", "telefonnummer", "mobil", "handy", "teléfono", "móvil", "téléphone", "portable", "telefono", "cellulare"],
    ...["telefone", "telemóvel", "celular", "telefoon", "telefoonnummer", "whatsapp"],
  ],
  message: [
    ...["message", "comments", "comment", "enquiry", "inquiry", "their message", "additional comments", "questions"],
    ...["nachricht", "anfrage", "mitteilung", "mensaje", "comentarios", "messaggio", "mensagem", "bericht", "opmerkingen"],
  ],
  reference: [
    ...["reference", "ref", "ref.", "property reference", "property ref", "property id", "listing id", "listing number"],
    ...["listing reference", "agent reference", "agent ref", "your reference", "mls", "mls number", "objektnummer", "objekt-nr"],
    ...["objekt-nr.", "objekt-id", "referencia", "référence", "riferimento", "referência", "referentie", "kennung"],
  ],
};
const PART_OF = new Map(Object.entries(LABELS).flatMap(([part, names]) => names.map((name) => [name, part as Part])));
const partOf = (label: string) =>
  PART_OF.get(
    label
      .replace(/[*_\s]+/g, " ")
      .trim()
      .toLowerCase(),
  );

/** The label a line starts with, and what stands behind it. */
function labelled(line: string): { part: Part; label: string; value: string } | null {
  const [, before, after] = line.match(/^\s*([^:：\n]{2,40})[:：]\s*(.*)$/) ?? [];
  const part = before && partOf(before);
  if (part) return { part, label: before.trim().toLowerCase(), value: clean(after.replace(/^\*+|\*+$/g, "")) };
  // A table cell of its own: the label stands alone and the value follows on the next line.
  const alone = partOf(line);
  return alone && alone !== "message" ? { part: alone, label: line.trim().toLowerCase(), value: "" } : null;
}
const ENDS = /^\s*(--+|__+|==+|\*\*\*+)/;

/**
 * "Name: …" lines, as portals write them. A label that comes twice with different values is not decided here: a
 * visitor may have typed one of them into the message.
 */
export function readLabels(text: string): Reading {
  const lines = text.replace(/\r/g, "").split("\n");
  const values: Partial<Record<Part, string>> = {};
  const seen = new Set<string>();
  for (let at = 0; at < lines.length; at++) {
    const line = labelled(lines[at]);
    if (!line) continue;
    let { value } = line;
    if (line.part === "message") {
      const rest: string[] = [value];
      while (at + 1 < lines.length && !labelled(lines[at + 1]) && !ENDS.test(lines[at + 1])) rest.push(lines[++at]);
      value = rest
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    } else if (!value) {
      let next = at + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next < lines.length && !labelled(lines[next])) {
        value = clean(lines[next]);
        at = next;
      }
    }
    if (!value) continue;
    const earlier = values[line.part];
    // A landline and a mobile number are two labels, and the first one is enough.
    const other = line.part === "phone" && !seen.has(line.label);
    if (earlier && !other && earlier.toLowerCase() !== value.toLowerCase()) return { reason: "two_values" };
    seen.add(line.label);
    values[line.part] ??= value;
  }
  if (seen.size < 2) return { reason: "unknown_layout" };
  const { name, first, last, email = "", phone = "", message = "", reference = "" } = values;
  return finish("labels", {
    ...{ name: name ?? [first, last].filter(Boolean).join(" "), email, phone, message, reference },
  });
}

// ------------------------------------------------------------------------------------------------ Portals that send data

/** The documented shape: docs/enquiries.md. */
export const portalEnquiry = z.object({
  id: z.union([z.string().trim().min(1).max(200), z.number()]).transform(String),
  name: z.string().trim().max(200).default(""),
  email: z.string().trim().max(200).nullish(),
  phone: z.string().trim().max(60).nullish(),
  message: z.string().trim().max(5000).nullish(),
  propertyReference: z.union([z.string().trim().max(100), z.number()]).nullish(),
  createdAt: z.iso.datetime({ offset: true }).nullish(),
});

export function readPortal(json: unknown): Reading {
  const parsed = portalEnquiry.safeParse(json);
  if (!parsed.success) return { reason: "unknown_layout" };
  const { name, email, phone, message, propertyReference } = parsed.data;
  return finish("portal", {
    ...{ name, email: email ?? "", phone: phone ?? "", message: message ?? "", reference: String(propertyReference ?? "") },
  });
}

/** Everything a stored enquiry says. Most say one thing; a feedback file may carry several people. */
export function readOriginal(original: Original): Reading[] {
  if (original.json !== undefined) return [readPortal(original.json)];
  if (original.xml) return readFeedback(original.xml);
  if (/<openimmo_feedback[\s>]/i.test(original.text)) return readFeedback(original.text);
  return [readLabels(original.text)];
}
