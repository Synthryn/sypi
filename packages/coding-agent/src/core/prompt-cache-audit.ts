import type { AgentMessage } from "@synthryn/sypi-agent-core";

export type PromptCacheAuditSeverity = "high" | "medium" | "advisory";

export interface PromptCacheAuditIssue {
  readonly severity: PromptCacheAuditSeverity;
  /** Byte-free explanation of the unstable prefix input and its cache impact. */
  readonly message: string;
}

export interface PromptCacheAuditSummary {
  readonly turn: number;
  readonly findings: number;
  readonly high: number;
  readonly medium: number;
  readonly advisory: number;
  readonly worst: PromptCacheAuditSeverity | undefined;
  readonly issues: readonly PromptCacheAuditIssue[];
}

export interface PromptCacheAuditResult {
  readonly summary: PromptCacheAuditSummary;
  readonly notify: boolean;
  readonly published: boolean;
}

/** Give the interactive warning a direct inspection path and likely remedies. */
export function formatPromptCacheAuditWarning(summary: PromptCacheAuditSummary): string {
  const itemLabel = summary.high === 1 ? "item" : "items";
  const firstIssue = summary.issues[0]?.message ?? "inspect /tokens for details";
  const remaining = summary.issues.length - 1;
  const otherCauses =
    remaining > 0 ? `; ${remaining} other cause${remaining === 1 ? "" : "s"}` : "";
  return `cache audit: ${summary.high} high-severity ${itemLabel} - ${firstIssue}${otherCauses} - run /tokens for the full breakdown`;
}

interface PromptCacheAuditTool {
  readonly name: string;
  readonly description?: string;
  readonly promptGuidelines?: readonly string[];
  readonly parameters?: unknown;
}

interface AuditInput {
  readonly systemPrompt: string;
  readonly tools: readonly PromptCacheAuditTool[];
  readonly messages: readonly AgentMessage[];
}

interface Detector {
  readonly severity: PromptCacheAuditSeverity;
  readonly pattern: RegExp;
  readonly label: string;
  readonly impact: string;
}

const DETECTORS: readonly Detector[] = [
  {
    severity: "high",
    pattern: /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g,
    label: "a calendar date",
    impact: "it can change between turns and reduce prefix-cache reuse",
  },
  {
    severity: "high",
    pattern: /\b\d{1,2}:[0-5]\d(?::[0-5]\d|\s?[AaPp][Mm]|\s?(?:UTC|GMT|Z|[ECMP][SD]T))\b/g,
    label: "a clock time",
    impact: "it can change between turns and reduce prefix-cache reuse",
  },
  {
    severity: "high",
    pattern: /\b1[6-9]\d{8}(?:\d{3})?\b/g,
    label: "a Unix timestamp",
    impact: "it changes between turns and breaks prefix-cache reuse",
  },
  {
    severity: "high",
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    label: "a UUID",
    impact: "it changes between turns and breaks prefix-cache reuse",
  },
  {
    severity: "high",
    pattern: /\b(?:mode|thinking[ _-]?(?:level|budget|effort))\s*[:=]/gi,
    label: "a mode or effort label",
    impact: "it changes the cached prefix when the setting changes",
  },
  {
    severity: "advisory",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    label: "an email address",
    impact: "it can differ between environments and reduce prefix-cache reuse",
  },
  {
    severity: "advisory",
    pattern: /(?:\/Users\/|\/home\/)[A-Za-z0-9._-]+/g,
    label: "an absolute user path",
    impact: "it can differ between environments and reduce prefix-cache reuse",
  },
  {
    severity: "advisory",
    pattern: /\b[0-9a-f]{32,}\b/gi,
    label: "a long hexadecimal id",
    impact: "it can differ between runs and reduce prefix-cache reuse",
  },
];

const SEVERITY_RANK: Readonly<Record<PromptCacheAuditSeverity, number>> = {
  high: 0,
  medium: 1,
  advisory: 2,
};

function countMatches(text: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.exec(text) !== null && count < 25) count += 1;
  return count;
}

function messageText(message: AgentMessage): string {
  const content: unknown = "content" in message ? message.content : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown): string[] => {
      if (typeof part !== "object" || part === null || !("type" in part) || part.type !== "text")
        return [];
      return "text" in part && typeof part.text === "string" ? [part.text] : [];
    })
    .join("\n");
}

function stableNames(tools: readonly PromptCacheAuditTool[]): boolean {
  for (let index = 1; index < tools.length; index += 1) {
    const previous = tools[index - 1];
    const current = tools[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      previous.name.localeCompare(current.name) > 0
    )
      return false;
  }
  return true;
}

function canonicalJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value, (_key, candidate: unknown) => {
      if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
        return candidate;
      const record = candidate as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .toSorted((left, right) => left.localeCompare(right))
          .map((key) => [key, record[key]]),
      );
    });
  } catch {
    return undefined;
  }
}

function addTextFindings(
  counts: Record<PromptCacheAuditSeverity, number>,
  issues: PromptCacheAuditIssue[],
  text: string,
  source: string,
): void {
  for (const detector of DETECTORS) {
    const matches = countMatches(text, detector.pattern);
    counts[detector.severity] += matches;
    if (matches > 0) {
      issues.push({
        severity: detector.severity,
        message: `${source} contains ${detector.label}; ${detector.impact}`,
      });
    }
  }
}

function summarize(input: AuditInput, turn: number): PromptCacheAuditSummary {
  const counts: Record<PromptCacheAuditSeverity, number> = { high: 0, medium: 0, advisory: 0 };
  const issues: PromptCacheAuditIssue[] = [];
  addTextFindings(counts, issues, input.systemPrompt, "system prompt");
  if (input.tools.length > 1 && !stableNames(input.tools)) {
    counts.advisory += 1;
    issues.push({
      severity: "advisory",
      message:
        "tool definitions are not name-sorted; serialization order changes cache-prefix bytes",
    });
  }
  for (const tool of input.tools) {
    addTextFindings(
      counts,
      issues,
      [tool.description ?? "", ...(tool.promptGuidelines ?? [])].join("\n"),
      `tool "${tool.name}" definition`,
    );
    if (tool.parameters !== undefined) {
      const canonical = canonicalJson(tool.parameters);
      if (canonical !== undefined && canonical !== JSON.stringify(tool.parameters)) {
        counts.advisory += 1;
        issues.push({
          severity: "advisory",
          message: `tool "${tool.name}" parameters use non-canonical key order; serialization changes cache-prefix bytes`,
        });
      }
    }
  }
  for (const message of input.messages.slice(0, -1)) {
    addTextFindings(counts, issues, messageText(message), "cached message history");
  }
  const worst = (Object.keys(SEVERITY_RANK) as PromptCacheAuditSeverity[]).find(
    (severity) => counts[severity] > 0,
  );
  return Object.freeze({
    turn,
    findings: counts.high + counts.medium + counts.advisory,
    high: counts.high,
    medium: counts.medium,
    advisory: counts.advisory,
    worst,
    issues: Object.freeze(issues),
  });
}

/** Core-owned cache-prefix audit. It retains summaries only; prompt bytes never leave its turn. */
export class PromptCacheAuditService {
  private turn = 0;
  private last: PromptCacheAuditSummary | undefined;
  private passiveNoticeSent = false;

  beginTurn(): number {
    this.turn += 1;
    return this.turn;
  }

  audit(input: AuditInput, turn = this.beginTurn()): PromptCacheAuditResult {
    const summary = summarize(input, turn);
    if (this.last !== undefined && summary.turn < this.last.turn) {
      return Object.freeze({ summary, notify: false, published: false });
    }
    this.last = summary;
    const notify = summary.high > 0 && !this.passiveNoticeSent;
    if (notify) this.passiveNoticeSent = true;
    return Object.freeze({ summary, notify, published: true });
  }

  publish(summary: PromptCacheAuditSummary): PromptCacheAuditSummary | undefined {
    if (this.last !== undefined && summary.turn < this.last.turn) return undefined;
    this.last = summary;
    return summary;
  }

  getLastSummary(): PromptCacheAuditSummary | undefined {
    return this.last;
  }
}
