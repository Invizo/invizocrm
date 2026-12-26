// Browser safe. What is brought over from an EspoCRM installation, in the order it is written.

export const OLD_TYPES = [
  "Account",
  "Contact",
  "Lead",
  "Target",
  "RealEstateProperty",
  "RealEstateRequest",
  "Opportunity",
  "Meeting",
  "Call",
  "Task",
  "Case",
  "Document",
] as const;
export type OldType = (typeof OLD_TYPES)[number];
export const isOldType = (value: string): value is OldType => (OLD_TYPES as readonly string[]).includes(value);

/** Where fields can be chosen, and what kind of record they fill here. The rest has a fixed form. */
export const KIND_OF = {
  Account: "companies",
  Contact: "contacts",
  Lead: "leads",
  Target: "leads",
  RealEstateProperty: "properties",
  RealEstateRequest: "requests",
  Opportunity: "deals",
} as const satisfies Partial<Record<OldType, string>>;
export type MappedType = keyof typeof KIND_OF;
export const isMapped = (type: string): type is MappedType => type in KIND_OF;
/** Types whose stream holds notes people wrote. */
export const WITH_NOTES: ReadonlySet<OldType> = new Set(Object.keys(KIND_OF) as OldType[]);

export type OldField = { name: string; type: string; suggested: string };
export type FoundType = {
  type: OldType;
  /** ok: may be read. no_access: the API user may not read it. absent: this installation does not have it. */
  state: "ok" | "no_access" | "absent";
  /** Null when the installation does not count. */
  total: number | null;
  fields: OldField[];
};
export type OldName = { id: string; name: string; email?: string };
export type Found = {
  at: string;
  types: FoundType[];
  users: OldName[];
  teams: OldName[];
  /** False when the API user may not see the list of people. */
  seesUsers: boolean;
  stages: string[];
};

/** Missing entries follow the suggestion. "": leave out. "keep": in a note. */
export type Mapping = {
  leaveOut?: OldType[];
  fields?: Partial<Record<MappedType, Record<string, string>>>;
  users?: Record<string, string>;
  teams?: Record<string, string>;
  stages?: Record<string, string>;
};

export type Count = {
  total: number | null;
  read: number;
  created: number;
  changed: number;
  same: number;
  /** Was here already under the same address or name, and is linked. */
  linked: number;
  /** Came over earlier and was removed here since. Not brought back. */
  gone: number;
  refused: number;
};
export type Counts = Partial<Record<OldType | "Note" | "File" | "OptOut", Count>>;
export const noCount = (total: number | null = null): Count => ({
  ...{ total, read: 0, created: 0, changed: 0, same: 0, linked: 0, gone: 0, refused: 0 },
});

export type RunView = {
  id: string;
  kind: "trial" | "import" | "retry";
  state: "running" | "stopped" | "done";
  problem: string | null;
  now: OldType | null;
  counts: Counts;
  startedAt: string;
  doneAt: string | null;
  startedBy: string;
  problems: { type: string; id: string; name: string; reason: string }[];
  problemTotal: number;
  /** Something is left that can be tried again. */
  canRetry: boolean;
};
export type EspoView = {
  connection: { address: string; keyHint: string; found: Found | null; mapping: Mapping } | null;
  runs: RunView[];
  members: { id: string; name: string }[];
  teams: { id: string; name: string }[];
  stages: { id: string; label: string }[];
  /** Fields of this workspace each type can fill. */
  targets: Record<MappedType, string[]>;
};
