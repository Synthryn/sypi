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
import { redactStructured } from "../../../packages/runtime/src/redaction/structured.ts";
import { ignorer, SEVERITIES, type Configuration, type Severity } from "./config.ts";
import { CODE_RULES, ENTROPY_RULE, extensionOf, SECRET_RULES, type Rule } from "./rules.ts";

export interface Finding {
  readonly severity: Severity;
  readonly category: "secrets" | "code" | "dependencies";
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
  /** Files read before the file or finding limit stopped the scan. */
  readonly truncated: boolean;
  /** Dependency manifests met on the way, workspace-relative. */
  readonly manifests: readonly string[];
}

export const MANIFEST = /^(?:package\.json|package-lock\.json|requirements[\w.-]*\.txt)$/u;
/** Files whose long random strings are hashes, not secrets. */
const NO_ENTROPY =
  /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|composer\.lock)$/u;
const PLACEHOLDER =
  /^(?:x+|\*+|\.+|changeme|change[-_]?me|example|placeholder|dummy|secret|password|test|your[-_ ].*|<.*>|\$.*|%.*|\{.*\})$/iu;
const COMMENT = /^\s*(?:\/\/|#|\*|\/\*|--|<!--)/u;
const QUOTED = /["'\x60]([A-Za-z0-9+/_=-]{24,})["'\x60]/gu;
const MAX_LINE = 4000;

export const rank = (severity: Severity) => SEVERITIES.indexOf(severity);

export function entropy(text: string): number {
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
  // The client masks secret-named assignments again when it draws the result; a quote left next to
  // a hidden value would then break the JSON, so a line it would change is cleaned of quotes here.
  const hidden = redactStructured(shown);
  if (hidden.changed) shown = hidden.value.replace(/["'\\]/gu, "");
  return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown;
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

/** Findings in one file's text; exported for the tests. */
export function scanText(path: string, text: string, config: Configuration): Finding[] {
  const extension = extensionOf(path);
  const out: Finding[] = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries())
    if (line.length <= MAX_LINE) out.push(...scanLine(line, path, index + 1, extension, config));
  return out;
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
export function scanRoot(
  workspace: string,
  path: string | undefined,
): { root: string; base: string } {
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
  const manifests: string[] = [];
  let files = 0;
  let truncated = false;
  const stack = [root];
  while (stack.length > 0 && !truncated) {
    const directory = stack.pop() as string;
    const entries = readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (signal?.aborted) throw new Error("Cancelled");
      const full = join(directory, entry.name);
      const rel = relative(base, full).split(sep).join("/");
      if (entry.isSymbolicLink() || ignored(rel)) continue;
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files >= config.maxFiles) {
        truncated = true;
        break;
      }
      if (MANIFEST.test(entry.name)) manifests.push(rel);
      if (lstatSync(full).size > config.maxFileBytes || isBinary(full)) continue;
      files += 1;
      findings.push(...scanText(rel, readFileSync(full, "utf8"), config));
    }
  }
  return { findings, files, truncated, manifests: manifests.toSorted() };
}
