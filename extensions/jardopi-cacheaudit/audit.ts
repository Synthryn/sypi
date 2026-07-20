/**
 * jardopi-cacheaudit/audit — the prefix audit engine (pure, host-free).
 *
 * `auditPrefix` folds the volatile-pattern detectors over an assembled prefix —
 * the system prompt, the tool definitions, and the leading (non-tail) messages —
 * and returns findings, each tagged with the region it sits in and a
 * recommendation to move it to the tail (or, for the two structural risks, to
 * canonicalize). The system prompt and tool block are the DEEPEST cache region,
 * so a volatile byte there is the worst: it voids every breakpoint after it.
 *
 * The tail (the live user turn) is excluded by the caller — volatile content in
 * the turn being sent uncached anyway is expected and not a finding.
 *
 * The input shapes are deliberately Pi-agnostic (`ToolLike`, `MessageLike`) so
 * the engine unit-tests with plain objects; `index.ts` adapts Pi's `ToolInfo`
 * and `AgentMessage` onto them.
 */
import {
  isCanonicalJson,
  isCanonicalOrder,
  scanText,
  type Severity,
  type VolatileKind,
} from "./detectors.ts";

/** A tool as the audit sees it (name + the strings/schema that reach the prefix). */
export interface ToolLike {
  name: string;
  /** "" when the tool has no description. */
  description: string;
  /** [] when the tool has no prompt guidelines. */
  guidelines: readonly string[];
  /** The JSON-schema parameters object (or undefined). */
  parameters: unknown;
}

/** A prefix message flattened to role + text for scanning. */
export interface MessageLike {
  role: string;
  text: string;
}

/** The assembled stable prefix to audit (the tail turn is already stripped). */
export interface AuditInput {
  systemPrompt: string;
  tools: readonly ToolLike[];
  /** Leading messages only — everything except the live tail turn. */
  prefixMessages: readonly MessageLike[];
}

/** Where in the prefix a finding sits (system prompt is deepest, worst). */
export type RegionKind = "system" | "tools" | "tool" | "message";

export interface Region {
  kind: RegionKind;
  /** Human label, e.g. a tool name or `#2 assistant`. */
  label: string;
}

/** Every finding kind: the volatile-text kinds plus the two structural risks. */
export type FindingKind = VolatileKind | "tool-order" | "json-key-order";

export interface Finding {
  kind: FindingKind;
  severity: Severity;
  region: Region;
  /** The matched value, or a short structural description. */
  snippet: string;
  recommendation: string;
}

export interface AuditReport {
  findings: Finding[];
  scanned: {
    systemPromptChars: number;
    toolCount: number;
    prefixMessageCount: number;
  };
}

/** Order findings worst-first for rendering. */
const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, advisory: 2 };

function describeRegion(region: Region): string {
  switch (region.kind) {
    case "system":
      return "the system prompt";
    case "tools":
      return "the tool list";
    case "tool":
      return `the "${region.label}" tool definition`;
    case "message":
      return `prefix message ${region.label}`;
  }
}

function recommendationFor(kind: FindingKind, region: Region): string {
  if (kind === "tool-order") {
    return "Emit tools in a stable canonical order (e.g. sorted by name) so the serialized tool block is byte-identical across runs.";
  }
  if (kind === "json-key-order") {
    return "Serialize this schema with a canonical (sorted) key order so a changed key-insertion order cannot void the cached prefix.";
  }
  return `Move this out of ${describeRegion(region)} into the live turn tail (a late system-reminder or the current user message), where re-sending it costs nothing.`;
}

/** Scan one text region and turn each hit into a finding. */
function findingsForText(text: string, region: Region): Finding[] {
  return scanText(text).map((hit) => ({
    kind: hit.kind,
    severity: hit.severity,
    region,
    snippet: hit.snippet,
    recommendation: recommendationFor(hit.kind, region),
  }));
}

/** Flatten a tool's model-visible strings (description + guidelines) for scanning. */
function toolText(tool: ToolLike): string {
  return [tool.description, ...tool.guidelines].filter((part) => part !== "").join("\n");
}

/**
 * Audit an assembled stable prefix. Findings are returned worst-first; the
 * report is `clean` (via `isClean`) only when the array is empty.
 */
export function auditPrefix(input: AuditInput): AuditReport {
  const findings: Finding[] = [];

  // System prompt — the deepest, most-reused region.
  findings.push(...findingsForText(input.systemPrompt, { kind: "system", label: "system prompt" }));

  // Tool block: a non-canonical ORDER risks a reorder-induced miss; each tool's
  // description/guidelines can carry volatile text; a non-canonical parameters
  // key order risks an insertion-order-induced miss.
  const names = input.tools.map((tool) => tool.name);
  if (names.length > 1 && !isCanonicalOrder(names)) {
    findings.push({
      kind: "tool-order",
      severity: "advisory",
      region: { kind: "tools", label: "tool list" },
      snippet: `${names.length} tools not in canonical order`,
      recommendation: recommendationFor("tool-order", { kind: "tools", label: "tool list" }),
    });
  }
  for (const tool of input.tools) {
    const region: Region = { kind: "tool", label: tool.name };
    findings.push(...findingsForText(toolText(tool), region));
    if (
      typeof tool.parameters === "object" &&
      tool.parameters !== null &&
      Object.keys(tool.parameters).length > 1 &&
      !isCanonicalJson(tool.parameters)
    ) {
      findings.push({
        kind: "json-key-order",
        severity: "advisory",
        region,
        snippet: `parameters schema key order is not canonical`,
        recommendation: recommendationFor("json-key-order", region),
      });
    }
  }

  // Leading messages (the caller has already stripped the tail turn).
  input.prefixMessages.forEach((message, i) => {
    findings.push(
      ...findingsForText(message.text, { kind: "message", label: `#${i} ${message.role}` }),
    );
  });

  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  return {
    findings,
    scanned: {
      systemPromptChars: input.systemPrompt.length,
      toolCount: input.tools.length,
      prefixMessageCount: input.prefixMessages.length,
    },
  };
}

/** No volatile content found in the stable prefix. */
export function isClean(report: AuditReport): boolean {
  return report.findings.length === 0;
}

/** A high-severity finding sits in the stable prefix (drives the passive notice). */
export function hasHighPrefixVolatility(report: AuditReport): boolean {
  return report.findings.some((finding) => finding.severity === "high");
}

/** Count findings by severity. */
export function severityCounts(report: AuditReport): Record<Severity, number> {
  const counts: Record<Severity, number> = { high: 0, medium: 0, advisory: 0 };
  for (const finding of report.findings) counts[finding.severity] += 1;
  return counts;
}

/** Cap the finding list in the rendered report. */
const MAX_RENDERED_FINDINGS = 15;

/** Render the audit as an ASCII Markdown report (docs render in a browser — no glyphs). */
export function renderReport(report: AuditReport): string {
  const { systemPromptChars, toolCount, prefixMessageCount } = report.scanned;
  const scannedLine = `Scanned: system prompt (${systemPromptChars} chars), ${toolCount} tools, ${prefixMessageCount} prefix messages.`;

  if (isClean(report)) {
    return `## Cache prefix audit\n\n${scannedLine}\n\nClean - no volatile content in the stable prefix. Cache breakpoints are byte-stable.`;
  }

  const counts = severityCounts(report);
  const lines: string[] = [
    "## Cache prefix audit",
    "",
    scannedLine,
    `Found ${counts.high} high, ${counts.medium} medium, ${counts.advisory} advisory risk(s) in the stable prefix.`,
    "A one-byte change here voids every cache breakpoint after it - watch `cache N%` in the statusline.",
    "",
  ];

  const shown = report.findings.slice(0, MAX_RENDERED_FINDINGS);
  for (const finding of shown) {
    lines.push(
      `- [${finding.severity}] ${describeRegion(finding.region)} - ${finding.kind}: "${finding.snippet}"`,
    );
    lines.push(`  -> ${finding.recommendation}`);
  }
  const hidden = report.findings.length - shown.length;
  if (hidden > 0) lines.push(`- ...and ${hidden} more.`);

  return lines.join("\n");
}

/** A single-line passive notice naming the worst offender; undefined when clean of highs. */
export function passiveNotice(report: AuditReport): string | undefined {
  if (!hasHighPrefixVolatility(report)) return undefined;
  const highs = report.findings.filter((finding) => finding.severity === "high");
  const first = highs[0];
  const where = first !== undefined ? `${describeRegion(first.region)} ("${first.snippet}")` : "";
  return `cache-audit: ${highs.length} high-severity volatile item(s) in the stable prefix are voiding prompt-cache breakpoints, e.g. ${where}. Run /cacheaudit for the full report.`;
}
