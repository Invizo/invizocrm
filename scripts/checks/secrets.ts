/**
 * Looks for keys, tokens and private addresses in every file of the repository, and with --history in every
 * version that was ever committed. The value itself is never printed. Commits that only a local tool refers to are
 * looked at too: they fail nothing, because a normal push leaves them behind, but `git push --mirror` would send them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isMain, readText, report, repositoryFiles, type Finding } from "./files";

const PATTERNS: [string, RegExp][] = [
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI-style key", /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{50,}/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["Google key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Stripe key", /\b[rs]k_live_[0-9A-Za-z]{16,}/],
  ["Retell key", /\bkey_[0-9a-f]{28,}\b/],
  ["signed token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["password in an address", /\b[a-z][a-z0-9+]*:\/\/[^\s:/@"'<>${}`]+:(?!x@|secret@|password@)[^\s@"'<>${}`]{6,}@/],
  ["64 character hex key", /(?:SECRET|KEY|TOKEN|PASSWORD)["']?\s*[:=]\s*["']?[0-9a-f]{64}\b/i],
];

// Reserved names from RFC 2606 and RFC 6761, plus the address style of tests.
const EXAMPLE_ADDRESS = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const EMAIL_ALLOWED = new Set(["noreply@anthropic.com", "git@github.com"]);
const SKIP = new Set(["pnpm-lock.yaml", "LICENSE", "THIRD-PARTY.md"]);

/** Words that must stay private, one per line, in a file that is itself ignored by Git. */
export function privateWords(path = ".private-words"): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 2 && !line.startsWith("#"));
}

export function findSecrets(file: string, text: string, words: string[] = []): Finding[] {
  if (SKIP.has(file)) return [];
  const found: Finding[] = [];
  text.split("\n").forEach((content, index) => {
    const line = index + 1;
    for (const [what, pattern] of PATTERNS) if (pattern.test(content)) found.push({ file, line, what });
    for (const [address] of content.matchAll(EMAIL)) {
      // Package names such as next@16.5.3 and image names such as photo@2x.png are not addresses.
      if (EXAMPLE_ADDRESS.test(address) || EMAIL_ALLOWED.has(address) || /\.(png|jpg|webp|svg)$/i.test(address)) continue;
      found.push({ file, line, what: "email address of a real domain" });
    }
    const lower = content.toLowerCase();
    if (words.some((word) => lower.includes(word.toLowerCase()))) found.push({ file, line, what: "word from .private-words" });
  });
  return found;
}

/** What a push sends. */
const PUBLISHED = ["--branches", "--tags", "--remotes"];
const LOCAL_ONLY = ["--all", "--not", ...PUBLISHED];

function historyFindings(words: string[], which: string[]): Finding[] {
  const found: Finding[] = [];
  const log = execFileSync("git", ["log", ...which, "-p", "--no-color", "--format=commit %h", "--unified=0"], {
    maxBuffer: 1 << 30,
  }).toString("utf8");
  let commit = "";
  let file = "";
  const added = new Map<string, string[]>();
  for (const line of log.split("\n")) {
    if (line.startsWith("commit ")) commit = line.slice(7);
    else if (line.startsWith("+++ b/")) file = line.slice(6);
    else if (line.startsWith("+") && !line.startsWith("+++")) {
      const key = `${commit}\0${file}`;
      if (!added.has(key)) added.set(key, []);
      added.get(key)!.push(line.slice(1));
    }
  }
  for (const [key, lines] of added) {
    const [hash, path] = key.split("\0");
    for (const hit of findSecrets(path, lines.join("\n"), words)) found.push({ ...hit, file: `${hash}:${path}` });
  }
  return found;
}

if (isMain(import.meta.url)) {
  const words = privateWords();
  const found = repositoryFiles().flatMap((file) => findSecrets(file, readText(file) ?? "", words));
  if (repositoryFiles().some((file) => /(^|\/)\.env(\.|$)/.test(file) && !file.endsWith(".env.example"))) {
    found.push({ file: ".env", line: 1, what: "settings file with real values" });
  }
  if (process.argv.includes("--history")) {
    found.push(...historyFindings(words, PUBLISHED));
    const local = historyFindings(words, LOCAL_ONLY);
    if (local.length)
      console.log(
        `Secret check: ${local.length} more in commits that only a local tool refers to:\n${local.map(({ file, line, what }) => `  ${file}:${line}  ${what}`).join("\n")}\nPush branches and tags only, never with --mirror.`,
      );
  }
  report("Secret check", found, "Remove the value, and replace it at the provider if it was ever pushed.");
}
