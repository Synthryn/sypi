import { pageAddressText, type AddressRequest } from "@synthryn/sypi/sdk/addresses";
import { SEVERITIES, type Severity } from "./config.ts";
import { countsLine } from "./report.ts";
import { validationLine } from "./validate.ts";
import { CODE_RULES, SECRET_RULES } from "./rules.ts";
import { longLineNote } from "./scan.ts";
import type { ScanStore, StoredFinding, StoredScan } from "./store.ts";

/** A bad address, or one that names no stored scan. */
export class AddressError extends Error {}

const USAGE = [
  "Stored security scans (each /security run and security.scan call is kept; the newest 20 stay):",
  "@security-scan/scans  the list; /<id> or /latest one scan's summary",
  "@security-scan/scans/<id>/findings[?severity=&category=&limit=]  its findings; /<fid> one finding",
  "@security-scan/scans/<id>/coverage  what was and was not looked at",
  "@security-scan/scans/<id>/report  a Markdown report",
  "@security-scan/scans/<id>/sarif  SARIF 2.1.0 for code-scanning tools",
].join("\n");
const LEVEL: Readonly<Record<Severity, string>> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "note",
};

const where = (f: StoredFinding) => `${f.path}:${f.line}`;
const counts = (scan: StoredScan) => countsLine(scan.counts);
const total = (scan: StoredScan) => SEVERITIES.reduce((n, s) => n + scan.counts[s], 0);
const scope = (scan: StoredScan) => (scan.path === "" ? "the whole workspace" : scan.path);

function summary(scan: StoredScan): string {
  const base = `@security-scan/scans/${scan.id}`;
  return [
    `Scan ${scan.id}: ${total(scan)} findings (${counts(scan)})`,
    `when: ${scan.at}`,
    `scope: ${scope(scan)}`,
    `categories: ${scan.categories.join(", ")}`,
    `files scanned: ${scan.scannedFiles}${scan.truncated ? " (stopped at the file limit)" : ""}`,
    ...(scan.validation ? [`${validationLine(scan)} (${scan.validation.at})`] : []),
    "",
    `Read ${base}/findings, ${base}/coverage, ${base}/report or ${base}/sarif.`,
  ].join("\n");
}

function findings(scan: StoredScan, query: URLSearchParams): string {
  const severity = query.get("severity");
  const category = query.get("category");
  if (severity !== null && !SEVERITIES.includes(severity as Severity))
    throw new AddressError(`severity is one of ${SEVERITIES.join(", ")}`);
  if (category !== null && !["secrets", "code"].includes(category))
    throw new AddressError("category is secrets or code");
  const limit = Number(query.get("limit") ?? 50);
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new AddressError("limit must be a positive whole number");
  const wanted = scan.findings.filter(
    (f) =>
      (severity === null || f.severity === severity) &&
      (category === null || f.category === category),
  );
  return [
    `${wanted.length} findings in scan ${scan.id}${wanted.length > limit ? `; the first ${limit}` : ""}`,
    "",
    "id | severity | rule | where | title",
    ...wanted
      .slice(0, limit)
      .map((f) => `${f.id} | ${f.severity} | ${f.rule} | ${where(f)} | ${f.title}`),
    ...(scan.findingsCut ? ["(the scan made more findings than are kept)"] : []),
    "",
    `Read @security-scan/scans/${scan.id}/findings/<id> for the snippet and fix.`,
  ].join("\n");
}

function detail(scan: StoredScan, id: string): string {
  const f = scan.findings.find((entry) => entry.id === id);
  if (!f) throw new AddressError(`Scan ${scan.id} has no finding ${id}.`);
  return [
    `${f.id} ${f.severity} ${f.title}`,
    `rule: ${f.rule}`,
    `category: ${f.category}`,
    `where: ${where(f)}`,
    ...(f.status ? [`status: ${f.status}`] : []),
    `snippet: ${f.snippet}`,
    `fix: ${f.fix}`,
  ].join("\n");
}

function coverage(scan: StoredScan): string {
  const { settings } = scan;
  const rules = scan.categories.reduce(
    (n, c) => n + (c === "secrets" ? SECRET_RULES.length : CODE_RULES.length),
    0,
  );
  const extensions = Object.entries(scan.extensions)
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([extension, n]) => `${extension === "" ? "(none)" : extension} ${n}`);
  return [
    `Coverage of scan ${scan.id}`,
    `scope: ${scope(scan)}`,
    `categories: ${scan.categories.join(", ")} (${rules} rules)`,
    `files scanned: ${scan.scannedFiles} of at most ${settings.maxFiles}${scan.truncated ? "; the file limit stopped the scan, later files were not read" : ""}`,
    `skipped: ${scan.skipped} binary files or files over ${settings.maxFileBytes} bytes`,
    ...(scan.longLines ? [longLineNote(scan.longLines)] : []),
    `ignored paths: ${settings.ignore.join(", ") || "(none)"}`,
    `lowest severity reported: ${settings.minSeverity}`,
    `random-looking strings: ${settings.entropyScan ? `reported above ${settings.entropyThreshold} bits per character` : "not reported"}`,
    `files by extension: ${extensions.join(", ") || "(none)"}`,
    "not covered: dependency advisories (see dep-updates /vulns), data flow, files beyond the limits above",
  ].join("\n");
}

function report(scan: StoredScan): string {
  const groups = SEVERITIES.flatMap((severity) => {
    const rows = scan.findings.filter((f) => f.severity === severity);
    return rows.length === 0
      ? []
      : [
          `## ${severity} (${rows.length})`,
          "",
          ...rows.flatMap((f) => [
            `- **${f.title}** (${f.rule}) at \`${where(f)}\``,
            `  - \`${f.snippet.replaceAll("`", "'")}\``,
            `  - Fix: ${f.fix}`,
          ]),
          "",
        ];
  });
  return [
    `# Security scan ${scan.id}`,
    "",
    `Scanned ${scope(scan)} on ${scan.at}: ${scan.scannedFiles} files, ${total(scan)} findings (${counts(scan)}).`,
    ...(scan.truncated ? ["The file limit stopped the scan early."] : []),
    ...(scan.findingsCut ? ["More findings were made than are listed."] : []),
    ...(scan.longLines ? [`${longLineNote(scan.longLines)}.`] : []),
    "",
    ...groups,
  ].join("\n");
}

function sarif(scan: StoredScan): string {
  const rules = new Map<string, StoredFinding>();
  for (const f of scan.findings) if (!rules.has(f.rule)) rules.set(f.rule, f);
  return JSON.stringify({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "sypi-security-scan",
            rules: [...rules.values()].map((f) => ({
              id: f.rule,
              shortDescription: { text: f.title },
              help: { text: f.fix },
              defaultConfiguration: { level: LEVEL[f.severity] },
            })),
          },
        },
        results: scan.findings.map((f) => ({
          ruleId: f.rule,
          level: LEVEL[f.severity],
          message: { text: f.title },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.path },
                region: { startLine: f.line, snippet: { text: f.snippet } },
              },
            },
          ],
        })),
      },
    ],
  });
}

/** `@security-scan/...`: the scans the package stored, read-only. */
export function readAddress(request: AddressRequest, store: ScanStore): string {
  const parts = request.path.split("/").filter((part) => part);
  if (parts.length === 0) return USAGE;
  const [kind, id, view, finding, ...extra] = parts;
  if (kind !== "scans" || extra.length > 0 || (finding !== undefined && view !== "findings"))
    throw new AddressError(USAGE);
  const query = new URLSearchParams(request.query);
  if (id === undefined) {
    const scans = store.list();
    if (scans.length === 0)
      return "No stored scans yet. Run /security or the security.scan tool; each run is kept here.";
    return [
      `${scans.length} stored scans, newest first`,
      "",
      "id | when | scope | findings",
      ...scans.map((s) => `${s.id} | ${s.at} | ${scope(s)} | ${total(s)} (${counts(s)})`),
    ].join("\n");
  }
  const scan = store.read(id);
  if (!scan)
    throw new AddressError(`No stored scan ${id}; read @security-scan/scans for the list.`);
  const text =
    view === undefined
      ? summary(scan)
      : view === "findings"
        ? finding === undefined
          ? findings(scan, query)
          : detail(scan, finding)
        : view === "coverage"
          ? coverage(scan)
          : view === "report"
            ? report(scan)
            : view === "sarif"
              ? sarif(scan)
              : undefined;
  if (text === undefined) throw new AddressError(USAGE);
  return pageAddressText(text, request.query);
}

/** The stored scans as `@security-scan/scans/<id>` entries, for completion and container search. */
export function listAddress(store: ScanStore): { entries: { path: string; detail: string }[] } {
  return {
    entries: store.list().map((s) => ({
      path: `scans/${s.id}`,
      detail: `${s.at} ${scope(s)}: ${total(s)} findings`.slice(0, 200),
    })),
  };
}
