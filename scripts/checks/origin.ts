/**
 * Keeps foreign material out: nothing from EspoCRM or paid templates, and code from AppCycle only when
 * docs/origin.md names the file it came from.
 */
import { existsSync } from "node:fs";
import { isMain, readText, report, repositoryFiles, type Finding } from "./files";

const FORBIDDEN: [string, RegExp][] = [
  [
    "EspoCRM code",
    /This file is part of EspoCRM|\bEspo\\(?:Core|Modules|Entities|ORM|Tools)\b|\bEspo\.(?:define|Utils|Ajax|loader)\b|modules\/crm\/views\//,
  ],
  ["paid template file", /\bnext-?admin\b/i],
];
const APPCYCLE = /\bapp-?cycle\b|\bshopify\b|\bmerchants?\b/i;

// Planning documents and these checks talk about the sources by name.
const MAY_NAME_SOURCES =
  /^(openspec\/|docs\/origin\.md$|DESIGN\.md$|\.claude\/|scripts\/checks\/|pnpm-lock\.yaml$|THIRD-PARTY\.md$)/;

export type Origin = { path: string; from: string; commit: string };

/** Rows of the table in docs/origin.md: | path here | path in AppCycle | commit | */
export function readOrigins(text: string): Origin[] {
  return [...text.matchAll(/^\| `([^`]+)` \| `([^`]+)` \| `?([0-9a-f]{7,40})`? \|/gm)].map(([, path, from, commit]) => ({
    path,
    from,
    commit,
  }));
}

export function findForeign(file: string, text: string): Finding[] {
  if (MAY_NAME_SOURCES.test(file)) return [];
  const found: Finding[] = [];
  text.split("\n").forEach((content, index) => {
    for (const [what, pattern] of FORBIDDEN) if (pattern.test(content)) found.push({ file, line: index + 1, what });
    if (APPCYCLE.test(content)) found.push({ file, line: index + 1, what: "name left over from AppCycle" });
  });
  return found;
}

export function findOriginGaps(origins: Origin[], exists: (path: string) => boolean): Finding[] {
  return origins
    .filter((origin) => !exists(origin.path))
    .map((origin) => ({ file: "docs/origin.md", line: 1, what: `lists ${origin.path}, which does not exist` }));
}

if (isMain(import.meta.url)) {
  const files = repositoryFiles();
  const found = files.flatMap((file) => findForeign(file, readText(file) ?? ""));
  found.push(...findOriginGaps(readOrigins(readText("docs/origin.md") ?? ""), existsSync));
  report("Origin check", found, "Remove it, or rename what was copied and list it in docs/origin.md.");
}
