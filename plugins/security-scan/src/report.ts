import { auditCommands, auditPins, loadAdvisories, readPins } from "./deps.ts";
import { SEVERITIES, type Configuration, type Severity } from "./config.ts";
import { rank, scanRoot, scanWorkspace, type Finding } from "./scan.ts";

export const CATEGORIES = ["secrets", "code", "dependencies"] as const;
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
  /** What the dependency check could and could not do, one sentence. */
  readonly dependencies: { readonly audited: boolean; readonly note: string };
}

const order = (a: Finding, b: Finding) =>
  rank(a.severity) - rank(b.severity) ||
  (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
  a.line - b.line;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function run(
  workspace: string,
  input: Input,
  config: Configuration,
  signal?: AbortSignal,
): Report {
  const wanted = new Set<Category>(input.categories ?? CATEGORIES);
  const scanned = scanWorkspace(workspace, input.path, config, signal);
  const findings = scanned.findings.filter((finding) => wanted.has(finding.category as Category));
  let dependencies = { audited: false, note: "" };
  if (wanted.has("dependencies")) {
    if (scanned.manifests.length === 0)
      dependencies = { audited: true, note: "No dependency manifests found." };
    else if (config.advisoriesFile === undefined) {
      const commands = auditCommands(scanned.manifests);
      dependencies = {
        audited: false,
        note: `Dependencies were not checked: no offline advisory file is set (advisoriesFile). Run ${commands.join(" and ") || "your ecosystem's audit tool"} with the command tool (needs your approval) for a full audit.`,
      };
    } else {
      const pins = readPins(scanRoot(workspace, undefined).base, scanned.manifests);
      const hits = auditPins(pins, loadAdvisories(config.advisoriesFile)).filter(
        (finding) => rank(finding.severity) <= rank(config.minSeverity),
      );
      findings.push(...hits);
      dependencies = {
        audited: true,
        note: `Checked ${plural(pins.length, "pinned dependency")} against the offline advisory file; only exact pins are checked, so version ranges need an audit tool (npm audit, pip-audit).`,
      };
    }
  }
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
    dependencies,
  };
}

export const countsLine = (counts: Readonly<Record<Severity, number>>): string =>
  SEVERITIES.filter((s) => counts[s] > 0)
    .map((s) => `${counts[s]} ${s}`)
    .join(" · ") || "no findings";

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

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
    pattern: countsLine(report.counts),
    count: report.findings.length,
    files: new Set(report.findings.map((f) => f.path)).size,
    truncated: report.truncated || matches.length < report.findings.length,
    message: clip(report.dependencies.note, 512),
    scanned: report.scannedFiles,
    dependenciesChecked: report.dependencies.audited,
    matches,
  });
  while (matches.length > 0 && Buffer.byteLength(JSON.stringify(build())) > MAX_BYTES)
    matches = matches.slice(0, Math.floor(matches.length * 0.8));
  return build();
}
