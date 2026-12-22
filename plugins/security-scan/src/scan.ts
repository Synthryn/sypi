import {
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  closeSync,
  realpathSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { clip } from "@synthryn/sypi/sdk/host";
import { ignorer, SEVERITIES, type Configuration, type Severity } from "./config.ts";
import { CODE_RULES, ENTROPY_RULE, extensionOf, SECRET_RULES, type Rule } from "./rules.ts";

export interface Finding {
  readonly severity: Severity;
  readonly category: "secrets" | "code";
  readonly rule: string;
  readonly title: string;
  /** Workspace-relative, `/` separated. */
  readonly path: string;
  readonly line: number;
  readonly snippet: string;
  readonly fix: string;
}

export interface Scanned {
  readonly findings: readonly Finding[];
  readonly files: number;
  /** The file limit stopped the scan. */
  readonly truncated: boolean;
  /** Files read, by lower-case extension ("" for none). */
  readonly extensions: Readonly<Record<string, number>>;
  /** Files passed over because they are binary or larger than the size limit. */
  readonly skipped: number;
  /** Lines of the files read that are too long to be matched. */
  readonly longLines: number;
}

/** Files whose long random strings are hashes, not secrets. */
const NO_ENTROPY =
  /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|composer\.lock)$/u;
const PLACEHOLDER =
  /^(?:x+|\*+|\.+|changeme|change[-_]?me|example|placeholder|dummy|secret|password|test|your[-_ ].*|<.*>|\$.*|%.*|\{.*\})$/iu;
const COMMENT = /^\s*(?:\/\/|#|\*|\/\*|--|<!--)/u;
const QUOTED = /["'\x60]([A-Za-z0-9+/_=-]{24,})["'\x60]/gu;
const MAX_LINE = 4000;

export const rank = (severity: Severity) => SEVERITIES.indexOf(severity);

function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values())
    bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}

const mask = (secret: string) =>
  secret.length >= 12 ? `${secret.slice(0, 3)}…[redacted]` : "[redacted]";

function snippetOf(line: string, secrets: readonly string[], limit: number): string {
  let shown = line.trim();
  for (const secret of secrets) shown = shown.split(secret).join(mask(secret));
  return clip(shown, limit);
}

/** Findings on one line, one per rule; a secret two rules both match is reported once. */
function scanLine(
  line: string,
  path: string,
  at: number,
  extension: string,
  config: Configuration,
): Finding[] {
  const found: { rule: Rule; category: Finding["category"]; secrets: string[] }[] = [];
  const known = new Set<string>();
  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of line.matchAll(rule.pattern)) {
      const grouped = match.groups?.["secret"] !== undefined;
      const secret = (match.groups?.["secret"] ?? match[0]).replace(/^(["'])(.*)\1$/u, "$2");
      if (secret === "" || known.has(secret) || (grouped && PLACEHOLDER.test(secret))) continue;
      known.add(secret);
      found.push({ rule, category: "secrets", secrets: rule.id === "private-key" ? [] : [secret] });
    }
  }
  if (config.entropyScan && found.length === 0 && !NO_ENTROPY.test(path)) {
    for (const match of line.matchAll(QUOTED)) {
      const value = match[1] as string;
      if (
        /\d/u.test(value) &&
        /[A-Za-z]/u.test(value) &&
        !value.includes("/") &&
        entropy(value) >= config.entropyThreshold
      )
        found.push({ rule: ENTROPY_RULE, category: "secrets", secrets: [value] });
    }
  }
  if (!COMMENT.test(line)) {
    for (const rule of CODE_RULES) {
      if (rule.extensions && !rule.extensions.includes(extension)) continue;
      if (rule.pattern.test(line)) found.push({ rule, category: "code", secrets: [] });
    }
  }
  const secrets = found.flatMap((entry) => entry.secrets);
  return found
    .filter((entry) => rank(entry.rule.severity) <= rank(config.minSeverity))
    .map(({ rule, category }) => ({
      severity: rule.severity,
      category,
      rule: rule.id,
      title: rule.title,
      path,
      line: at,
      snippet: snippetOf(line, secrets, config.snippetChars),
      fix: rule.fix,
    }));
}

/** What was not matched, for the reports; empty when every line was. */
export const longLineNote = (count: number): string =>
  count > 0 ? `${count} lines over ${MAX_LINE} characters not scanned` : "";

/** Findings in one file's text, and how many of its lines were too long to match. */
export function scanText(
  path: string,
  text: string,
  config: Configuration,
): { readonly findings: Finding[]; readonly longLines: number } {
  const extension = extensionOf(path);
  const findings: Finding[] = [];
  let longLines = 0;
  for (const [index, line] of text.split("\n").entries())
    if (line.length > MAX_LINE) longLines += 1;
    else findings.push(...scanLine(line, path, index + 1, extension, config));
  return { findings, longLines };
}

const isBinary = (path: string): boolean => {
  const descriptor = openSync(path, "r");
  try {
    const head = Buffer.alloc(4096);
    return head.subarray(0, readSync(descriptor, head, 0, 4096, 0)).includes(0);
  } finally {
    closeSync(descriptor);
  }
};

/** The scan root inside the workspace: `path` is workspace-relative and may not leave it. */
function scanRoot(workspace: string, path: string | undefined): { root: string; base: string } {
  const base = realpathSync(workspace);
  const root = realpathSync(resolve(base, path ?? "."));
  if (root !== base && !root.startsWith(base + sep)) throw new Error("path leaves the workspace");
  return { root, base };
}

export function scanWorkspace(
  workspace: string,
  path: string | undefined,
  config: Configuration,
  signal?: AbortSignal,
): Scanned {
  const { root, base } = scanRoot(workspace, path);
  const ignored = ignorer(config.ignore);
  const findings: Finding[] = [];
  let files = 0;
  let skipped = 0;
  let longLines = 0;
  const extensions: Record<string, number> = {};
  const stopped = { limit: false };
  /** Reads one file; false once the file limit stops the scan. */
  const visit = (full: string): boolean => {
    if (files >= config.maxFiles) {
      stopped.limit = true;
      return false;
    }
    if (lstatSync(full).size > config.maxFileBytes || isBinary(full)) {
      skipped += 1;
      return true;
    }
    files += 1;
    const rel = relative(base, full).split(sep).join("/");
    const extension = extensionOf(rel);
    extensions[extension] = (extensions[extension] ?? 0) + 1;
    const scanned = scanText(rel, readFileSync(full, "utf8"), config);
    findings.push(...scanned.findings);
    longLines += scanned.longLines;
    return true;
  };
  // A file as the scan root is scanned itself, whatever the ignore list says about its name.
  if (lstatSync(root).isFile()) visit(root);
  const stack = lstatSync(root).isDirectory() ? [root] : [];
  while (stack.length > 0 && !stopped.limit) {
    const directory = stack.pop() as string;
    const entries = readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (signal?.aborted) throw new Error("Cancelled");
      const full = join(directory, entry.name);
      const rel = relative(base, full).split(sep).join("/");
      if (entry.isSymbolicLink() || ignored(rel)) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && !visit(full)) break;
    }
  }
  return { findings, files, truncated: stopped.limit, extensions, skipped, longLines };
}
