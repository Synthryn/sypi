/** Prompt-cache audit facts projected from the active session context. */
import type { PromptCacheAuditSummary } from "@synthryn/sypi-coding-agent/extension-api";
import type { ProbeResult } from "./probes-shared.ts";

export function probePromptCacheAudit(summary: PromptCacheAuditSummary | undefined): ProbeResult {
  if (summary === undefined) {
    return {
      id: "prompt-cache-audit",
      title: "prompt cache audit",
      health: "ok",
      summary: "not checked this session",
      detail: ["next: run a command to audit the provider-bound prompt"],
    };
  }

  if (summary.findings === 0) {
    return {
      id: "prompt-cache-audit",
      title: "prompt cache audit",
      health: "ok",
      summary: `stable prefix on turn ${summary.turn}`,
      detail: [],
    };
  }

  const findingLabel = summary.findings === 1 ? "finding" : "findings";
  const details = summary.issues.map((issue) => issue.message);
  if (details.length === 0) {
    details.push("the audit found unstable provider-bound prefix input");
  }
  details.push("next: run /tokens for the full context breakdown and remove changing labels");
  return {
    id: "prompt-cache-audit",
    title: "prompt cache audit",
    health: "warn",
    summary: `${summary.findings} ${findingLabel} on turn ${summary.turn} (${summary.high} high, ${summary.medium} medium, ${summary.advisory} advisory)`,
    detail: details,
  };
}
