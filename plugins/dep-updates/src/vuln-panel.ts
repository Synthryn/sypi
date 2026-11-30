import { LEVELS, type Level } from "./cvss.ts";
import type { Node, PanelInput } from "./panel.ts";
import { filtered, scoreText, type Finding } from "./vulns.ts";

export const FLOORS: readonly (readonly [Level, string])[] = [
  ["low", "All"],
  ["moderate", "Moderate and up"],
  ["high", "High and up"],
  ["critical", "Critical only"],
];
/** A host panel holds 128 nodes; a package group costs at most 10 (see `FINDINGS`). */
const PAGE_MAX = 8;
const FINDINGS = 2;

/** Packages drawn per page of the vulnerability panel. */
export const vulnPage = (rowsShown: number) => Math.min(rowsShown, PAGE_MAX);

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

function findingNodes(finding: Finding, pkg: string, input: PanelInput): Node[] {
  const { config } = input;
  const id = `${pkg}:${finding.id}`;
  return [
    {
      kind: "text",
      nodeId: `v:${id}`,
      text: clip([finding.id, ...finding.aliases].join("  "), 200),
    },
    {
      kind: "text",
      nodeId: `s:${id}`,
      text: clip(
        `${finding.summary === "" ? "No summary" : finding.summary} — ${
          finding.fixed.length === 0
            ? "no fixed version listed"
            : `fixed in ${finding.fixed.join(", ")}`
        }`,
        240,
      ),
    },
    {
      kind: "badges",
      nodeId: `b:${id}`,
      items: [
        { label: scoreText(finding), tone: config.vulnTones[finding.level] },
        ...(finding.kev
          ? [{ label: "exploited (CISA KEV)", tone: config.vulnTones.critical }]
          : []),
      ],
    },
    { kind: "button", nodeId: `open:${pkg}|${clip(finding.id, 100)}`, label: "Open advisory" },
  ];
}

/** The vulnerability view of the deps panel: what OSV knows about the lockfile's releases. */
export function vulnChildren(input: PanelInput): Node[] {
  const { view, config } = input;
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const modes: Node = { kind: "button", nodeId: "mode:outdated", label: "Outdated packages" };
  const rescan: Node = { kind: "button", nodeId: "refresh", label: "Look up again" };
  const report = view.report;
  if (report === undefined) {
    out.push(
      { kind: "text", nodeId: "error", text: clip(view.error || "No lookup yet.", 400) },
      rescan,
      modes,
    );
    return out;
  }
  const hits = filtered(report, view.floor, view.filter);
  const counts = new Map<Level, number>();
  for (const hit of report.hits)
    for (const finding of hit.findings)
      counts.set(finding.level, (counts.get(finding.level) ?? 0) + 1);
  out.push({
    kind: "badges",
    nodeId: "counts",
    items: [
      ...LEVELS.filter((level) => counts.has(level)).map((level) => ({
        label: `${level} ${counts.get(level)}`,
        tone: config.vulnTones[level],
      })),
      ...(report.kev
        ? [
            {
              label: `exploited ${report.hits.flatMap((hit) => hit.findings).filter((finding) => finding.kev).length}`,
              tone: config.vulnTones.critical,
            },
          ]
        : []),
    ],
  });
  out.push({
    kind: "text",
    nodeId: "summary",
    text:
      report.hits.length === 0
        ? `No known vulnerabilities in ${report.checked} locked releases (${report.files.join(", ") || "no lockfile"}).`
        : `${report.hits.length} of ${report.checked} locked releases have advisories (${report.files.join(", ")}).`,
  });
  for (const [at, note] of report.notes.entries())
    out.push({ kind: "text", nodeId: `note:${at}`, text: clip(note, 240) });
  const size = vulnPage(config.rowsShown);
  if (view.offset >= hits.length) view.offset = 0;
  const page = hits.slice(view.offset, view.offset + size);
  for (const hit of page) {
    const name = `${hit.pkg.ecosystem}:${hit.pkg.name}@${hit.pkg.version}`;
    const shown = hit.findings.slice(0, FINDINGS);
    out.push({
      kind: "group",
      nodeId: `pkg:${clip(name, 200)}`,
      label: clip(`${hit.pkg.name} ${hit.pkg.version} (${hit.findings.length})`, 120),
      children: [
        ...shown.flatMap((finding) => findingNodes(finding, clip(name, 120), input)),
        ...(hit.findings.length > shown.length
          ? [
              {
                kind: "text" as const,
                nodeId: `more:${clip(name, 200)}`,
                text: `+${hit.findings.length - shown.length} more: ask the agent for vulns_check.`,
              },
            ]
          : []),
      ],
    });
  }
  const end = view.offset + page.length;
  if (hits.length > end)
    out.push({
      kind: "text",
      nodeId: "more",
      text: `${hits.length} packages, showing ${view.offset + 1}-${end}.`,
    });
  if (view.offset > 0) out.push({ kind: "button", nodeId: "prev", label: "Previous" });
  if (hits.length > end) out.push({ kind: "button", nodeId: "next", label: "Next" });
  if (report.hits.length > 0) {
    out.push({
      kind: "choice",
      nodeId: "minsev",
      label: "Severity",
      options: FLOORS.map(([id, label]) => ({ id, label })),
      selectedId: view.floor,
    });
    out.push({
      kind: "input",
      nodeId: "filter",
      label: "Filter by name",
      value: view.filter,
      maxBytes: 128,
    });
  }
  out.push(rescan, modes);
  return out;
}
