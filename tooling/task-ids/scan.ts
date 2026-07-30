/**
 * Tracker id integrity. `tasks/` and `tasks/archive/` are two independently
 * numbered generations, so an id present in both is expected and never
 * reported. This scanner checks ambiguity inside one generation, plus whether
 * "next id is one past the live maximum" can still land on an archived ticket.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export type Namespace = "live" | "archive";

export type Finding =
  | {
      readonly kind: "duplicate-id";
      readonly namespace: Namespace;
      readonly id: number;
      readonly files: readonly string[];
    }
  | {
      readonly kind: "id-mismatch";
      readonly namespace: Namespace;
      readonly file: string;
      readonly declared: string;
    }
  | { readonly kind: "id-missing"; readonly namespace: Namespace; readonly file: string }
  | { readonly kind: "allocation-unsafe"; readonly liveMax: number; readonly archiveMax: number };

/** Surfaced but never fatal: a ticket-shaped file outside both namespaces. */
export type Advisory = { readonly kind: "out-of-namespace"; readonly file: string };

export type ScanResult = {
  readonly findings: readonly Finding[];
  readonly advisories: readonly Advisory[];
  readonly liveCount: number;
  readonly archiveCount: number;
  readonly nextSafeId: number;
};

type Located = {
  readonly namespace: Namespace | undefined;
  readonly file: string;
  readonly id: number;
};

const TICKET_FILE = /^T-(\d+)\.md$/;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
const ID_FIELD = /^id:[ \t]*(.+?)[ \t]*$/m;

/**
 * Only a direct child of the tracker root or of `archive/` is a ticket. Depth is
 * the whole rule: the tracker resolves an id by joining a name onto one of those
 * two directories, so anything deeper can never be reached by that lookup.
 */
function namespaceOf(rel: string): Namespace | undefined {
  const parts = rel.split(sep);
  if (parts.length === 1) return "live";
  if (parts.length === 2 && parts[0] === "archive") return "archive";
  return undefined;
}

function walk(root: string, dir: string, out: Located[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(root, abs, out);
      continue;
    }
    const match = TICKET_FILE.exec(entry.name);
    const digits = match?.[1];
    if (digits === undefined) continue;
    const rel = relative(root, abs);
    out.push({ namespace: namespaceOf(rel), file: rel, id: Number.parseInt(digits, 10) });
  }
}

/** The `id:` scalar from a ticket's front matter, quotes stripped. */
function declaredId(text: string): string | undefined {
  const block = FRONT_MATTER.exec(text);
  if (block?.[1] === undefined) return undefined;
  const field = ID_FIELD.exec(block[1]);
  if (field?.[1] === undefined) return undefined;
  return field[1].replace(/^["']|["']$/g, "");
}

export function scanTracker(root: string): ScanResult {
  const located: Located[] = [];
  walk(root, root, located);

  const findings: Finding[] = [];
  const advisories: Advisory[] = [];
  const byNamespace = new Map<Namespace, Map<number, string[]>>([
    ["live", new Map()],
    ["archive", new Map()],
  ]);

  for (const entry of located) {
    if (entry.namespace === undefined) {
      advisories.push({ kind: "out-of-namespace", file: entry.file });
      continue;
    }
    const ids = byNamespace.get(entry.namespace);
    if (ids === undefined) continue;
    const seen = ids.get(entry.id);
    if (seen === undefined) ids.set(entry.id, [entry.file]);
    else seen.push(entry.file);

    const declared = declaredId(readFileSync(join(root, entry.file), "utf8"));
    const expected = entry.file.slice(entry.file.lastIndexOf(sep) + 1, -".md".length);
    if (declared === undefined) {
      findings.push({ kind: "id-missing", namespace: entry.namespace, file: entry.file });
    } else if (declared !== expected) {
      findings.push({
        kind: "id-mismatch",
        namespace: entry.namespace,
        file: entry.file,
        declared,
      });
    }
  }

  for (const [namespace, ids] of byNamespace) {
    for (const [id, files] of ids) {
      if (files.length > 1) {
        findings.push({ kind: "duplicate-id", namespace, id, files: files.toSorted() });
      }
    }
  }

  const liveIds = [...(byNamespace.get("live")?.keys() ?? [])];
  const archiveIds = [...(byNamespace.get("archive")?.keys() ?? [])];
  if (liveIds.length > 0 && archiveIds.length > 0) {
    const liveMax = Math.max(...liveIds);
    const archiveMax = Math.max(...archiveIds);
    if (liveMax < archiveMax) findings.push({ kind: "allocation-unsafe", liveMax, archiveMax });
  }

  // Conservative on purpose: out-of-namespace debris counts toward the high
  // water mark, so a stray high number is skipped rather than reused.
  const allIds = located.map((entry) => entry.id);
  return {
    findings: findings.toSorted((a, b) => formatFinding(a).localeCompare(formatFinding(b))),
    advisories: advisories.toSorted((a, b) => a.file.localeCompare(b.file)),
    liveCount: liveIds.length,
    archiveCount: archiveIds.length,
    nextSafeId: allIds.length > 0 ? Math.max(...allIds) + 1 : 1,
  };
}

export function formatFinding(finding: Finding): string {
  switch (finding.kind) {
    case "duplicate-id":
      return `${finding.namespace}: id T-${String(finding.id).padStart(3, "0")} resolves to ${finding.files.join(" and ")} - renumber one of them`;
    case "id-mismatch":
      return `${finding.namespace}: ${finding.file} declares id ${finding.declared} - make the front matter match the filename`;
    case "id-missing":
      return `${finding.namespace}: ${finding.file} has no front-matter id - restore it or move the file out of the tracker`;
    case "allocation-unsafe":
      return `allocation: live max T-${finding.liveMax} is below archive max T-${finding.archiveMax} - allocate past the archive, not past the live maximum`;
  }
}

export function formatAdvisory(advisory: Advisory): string {
  return `note: ${advisory.file} is ticket-shaped but sits below a namespace root - no id resolves to it`;
}
