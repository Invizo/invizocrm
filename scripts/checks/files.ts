import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Files that are in the repository or would be added to it: tracked plus new ones that are not ignored. */
export function repositoryFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { maxBuffer: 1 << 28 });
  return [...new Set(out.toString("utf8").split("\0").filter(Boolean))].sort();
}

const BINARY = /\.(png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|mp3|mp4|pdf|zip)$/i;

/** Text of a file, or null for binary files and files that were deleted but not committed yet. */
export function readText(file: string): string | null {
  if (BINARY.test(file)) return null;
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export type Finding = { file: string; line: number; what: string };

export function report(name: string, findings: Finding[], fix: string): void {
  if (findings.length === 0) {
    console.log(`${name}: nothing found.`);
    return;
  }
  for (const finding of findings) console.error(`${finding.file}:${finding.line}  ${finding.what}`);
  console.error(`\n${name}: ${findings.length} found. ${fix}`);
  process.exit(1);
}

/** Runs `main` only when the file is started directly, not when a test imports it. */
export function isMain(url: string): boolean {
  return process.argv[1] !== undefined && new URL(url).pathname === encodeURI(process.argv[1]);
}
