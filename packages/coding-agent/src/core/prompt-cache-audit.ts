import type { AgentMessage } from "@synthryn/sypi-agent-core";

export type PromptCacheAuditSeverity = "high" | "medium" | "advisory";

export interface PromptCacheAuditSummary {
  readonly turn: number;
  readonly findings: number;
  readonly high: number;
  readonly medium: number;
  readonly advisory: number;
  readonly worst: PromptCacheAuditSeverity | undefined;
}

export interface PromptCacheAuditResult {
  readonly summary: PromptCacheAuditSummary;
  readonly notify: boolean;
  readonly published: boolean;
}

/** Give the interactive warning a direct inspection path and likely remedies. */
export function formatPromptCacheAuditWarning(summary: PromptCacheAuditSummary): string {
  const itemLabel = summary.high === 1 ? "item" : "items";
  return `cache audit: ${summary.high} high-severity volatile stable-prefix ${itemLabel} · run /tokens to inspect the prompt and remove dates, times, ids, or mode labels`;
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

const DETECTORS: readonly [PromptCacheAuditSeverity, RegExp][] = [
  ["high", /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g],
  ["high", /\b\d{1,2}:[0-5]\d(?::[0-5]\d|\s?[AaPp][Mm]|\s?(?:UTC|GMT|Z|[ECMP][SD]T))\b/g],
  ["high", /\b1[6-9]\d{8}(?:\d{3})?\b/g],
  ["high", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi],
  ["high", /\b(?:mode|thinking[ _-]?(?:level|budget|effort))\s*[:=]/gi],
  ["advisory", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ["advisory", /(?:\/Users\/|\/home\/)[A-Za-z0-9._-]+/g],
  ["advisory", /\b[0-9a-f]{32,}\b/gi],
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

function addTextFindings(counts: Record<PromptCacheAuditSeverity, number>, text: string): void {
  for (const [severity, pattern] of DETECTORS) counts[severity] += countMatches(text, pattern);
}

function summarize(input: AuditInput, turn: number): PromptCacheAuditSummary {
  const counts: Record<PromptCacheAuditSeverity, number> = { high: 0, medium: 0, advisory: 0 };
  addTextFindings(counts, input.systemPrompt);
  if (input.tools.length > 1 && !stableNames(input.tools)) counts.advisory += 1;
  for (const tool of input.tools) {
    addTextFindings(counts, [tool.description ?? "", ...(tool.promptGuidelines ?? [])].join("\n"));
    if (tool.parameters !== undefined) {
      const canonical = canonicalJson(tool.parameters);
      if (canonical !== undefined && canonical !== JSON.stringify(tool.parameters))
        counts.advisory += 1;
    }
  }
  for (const message of input.messages.slice(0, -1)) addTextFindings(counts, messageText(message));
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
