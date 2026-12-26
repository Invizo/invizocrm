import type { RecordDefinition } from "@/lib/records/definitions";

export type FoundRecord = {
  type: string;
  id: string;
  label: string;
  detail: string;
  href: string;
  group: RecordDefinition["slug"] | "mail";
};
