/**
 * Every package that ships with InvizoCRM must have a license that fits AGPL-3.0-or-later.
 *   pnpm check:licenses            fails on a package that does not fit or a list that is out of date
 *   pnpm check:licenses --write    writes THIRD-PARTY.md
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isMain } from "./files";

export type Package = { name: string; version: string; license: string; homepage?: string };

const FITTING = new Set([
  "MIT",
  "MIT-0",
  "ISC",
  "0BSD",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "Zlib",
  "Python-2.0",
  "WTFPL",
  "MPL-2.0",
  "LGPL-3.0",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "LGPL-2.1-or-later",
  "GPL-2.0-or-later",
  "GPL-3.0",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "AGPL-3.0",
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  // Data and fonts, not code.
  "CC-BY-4.0",
  "OFL-1.1",
]);

/** Packages whose license field only points to a file. The file was read, and this is the license it offers. */
const READ_BY_HAND: Record<string, string> = { tinymce: "GPL-2.0-or-later" };

/** True when the license expression can be met: one side of OR, every side of AND. */
export function fits(expression: string): boolean {
  const text = expression.trim().replace(/^\((.*)\)$/, "$1");
  if (/ OR /i.test(text)) return text.split(/ OR /i).some(fits);
  if (/ AND /i.test(text)) return text.split(/ AND /i).every(fits);
  return FITTING.has(text.replace(/[()]/g, "").trim());
}

export function notFitting(packages: Package[]): Package[] {
  return packages.filter((entry) => !fits(entry.license));
}

function installed(): Package[] {
  const out = execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], { maxBuffer: 1 << 28 }).toString("utf8");
  const groups = JSON.parse(out) as Record<string, { name: string; versions: string[]; license: string; homepage?: string }[]>;
  return (
    Object.values(groups)
      .flat()
      .flatMap((entry) =>
        entry.versions.map((version) => ({
          name: entry.name,
          version,
          license: READ_BY_HAND[entry.name] ?? entry.license,
          homepage: entry.homepage,
        })),
      )
      .filter((entry) => !entry.name.startsWith("@invizocrm/"))
      // Installed on a Mac only, so the list would differ on every other machine.
      .filter((entry) => entry.name !== "fsevents")
      // Builds for one operating system differ per machine and follow the license of their main package.
      .filter((entry) => !/(darwin|linux|win32|freebsd|android)[-a-z0-9]*$/.test(entry.name) || /sharp-libvips/.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }))
  );
}

export function listing(packages: Package[]): string {
  const rows = [
    ...new Map(
      packages.filter((entry) => !/sharp-libvips/.test(entry.name)).map((entry) => [`${entry.name}@${entry.version}`, entry]),
    ).values(),
  ];
  return [
    "# Third-party software",
    "",
    "Packages that ship with InvizoCRM, written by `pnpm check:licenses --write`. Fonts and copied code are at the end.",
    "",
    "| Package | Version | License |",
    "|---|---|---|",
    ...rows.map((entry) => `| ${entry.name} | ${entry.version} | ${entry.license} |`),
    "",
    "## Fonts and other parts",
    "",
    "| Part | License |",
    "|---|---|",
    "| Inter | OFL-1.1 |",
    "| Bricolage Grotesque | OFL-1.1 |",
    "| libvips, used by sharp | LGPL-3.0-or-later |",
    "",
  ].join("\n");
}

if (isMain(import.meta.url)) {
  const packages = installed();
  const wrong = notFitting(packages);
  for (const entry of wrong)
    console.error(`${entry.name} ${entry.version} has the license "${entry.license}", which does not fit AGPL-3.0-or-later.`);
  if (wrong.length > 0) process.exit(1);
  const text = listing(packages);
  if (process.argv.includes("--write")) writeFileSync("THIRD-PARTY.md", text);
  else if (!existsSync("THIRD-PARTY.md") || readFileSync("THIRD-PARTY.md", "utf8") !== text) {
    console.error("THIRD-PARTY.md is out of date. Run: pnpm check:licenses --write");
    const [is, should] = [existsSync("THIRD-PARTY.md") ? readFileSync("THIRD-PARTY.md", "utf8") : "", text].map((all) =>
      all.split("\n"),
    );
    for (const line of should.filter((row) => !is.includes(row))) console.error(`Missing: ${line}`);
    for (const line of is.filter((row) => !should.includes(row))) console.error(`Too much: ${line}`);
    process.exit(1);
  }
  console.log(`License check: ${packages.length} packages fit.`);
}
