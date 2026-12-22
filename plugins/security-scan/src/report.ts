import { SEVERITIES, type Configuration, type Severity } from "./config.ts";
import { longLineNote, rank, scanWorkspace, type Finding } from "./scan.ts";
import { clip } from "@synthryn/sypi/sdk/host";

export const CATEGORIES = ["secrets", "code"] as const;
export type Category = (typeof CATEGORIES)[number];
export interface Input {
  readonly path?: string;
  readonly categories?: readonly Category[];
}

/** Bytes the card may use; a host frame is 65536 and carries an envelope. */
const MAX_BYTES = 48000;

export interface Report {
  readonly findings: readonly Finding[];
  readonly shown: readonly Finding[];
  readonly counts: Readonly<Record<Severity, number>>;
  readonly scannedFiles: number;
  readonly truncated: boolean;
  readonly extensions: Readonly<Record<string, number>>;
  readonly skipped: number;
  readonly longLines: number;
}

const order = (a: Finding, b: Finding) =>
  rank(a.severity) - rank(b.severity) ||
  (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
  a.line - b.line;

export function run(
  workspace: string,
  input: Input,
  config: Configuration,
  signal?: AbortSignal,
): Report {
  const wanted = new Set<Category>(input.categories ?? CATEGORIES);
  const scanned = scanWorkspace(workspace, input.path, config, signal);
  const findings = scanned.findings.filter((finding) => wanted.has(finding.category));
  findings.sort(order);
  const counts = Object.fromEntries(
    SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]),
  ) as Record<Severity, number>;
  return {
    findings,
    shown: findings.slice(0, config.maxFindings),
    counts,
    scannedFiles: scanned.files,
    truncated: scanned.truncated,
    extensions: scanned.extensions,
    skipped: scanned.skipped,
    longLines: scanned.longLines,
  };
}

export const countsLine = (counts: Readonly<Record<Severity, number>>): string =>
  SEVERITIES.filter((s) => counts[s] > 0)
    .map((s) => `${counts[s]} ${s}`)
    .join(" · ") || "no findings";

/**
 * The tool result in the search-match shape the client draws as a card: findings in severity order,
 * each a snippet at its own line with its severity, rule and suggested fix beside it.
 */
export function card(report: Report): Record<string, unknown> {
  let matches = report.shown.map((finding) => ({
    path: finding.path,
    startLine: finding.line,
    endLine: finding.line,
    text: finding.snippet,
    captures: [
      { key: "severity", value: finding.severity },
      { key: "rule", value: clip(finding.title, 128) },
      { key: "fix", value: clip(finding.fix, 128) },
    ],
  }));
  const build = () => ({
    language: "security",
    // The search card's count line is matches per file with a match; this says how much was read.
    pattern: [
      countsLine(report.counts),
      `${report.scannedFiles} files scanned`,
      longLineNote(report.longLines),
    ]
      .filter(Boolean)
      .join(" · "),
    count: report.findings.length,
    files: new Set(report.findings.map((f) => f.path)).size,
    truncated: report.truncated || matches.length < report.findings.length,
    scanned: report.scannedFiles,
    matches,
  });
  while (matches.length > 0 && Buffer.byteLength(JSON.stringify(build())) > MAX_BYTES)
    matches = matches.slice(0, Math.floor(matches.length * 0.8));
  return build();
}
