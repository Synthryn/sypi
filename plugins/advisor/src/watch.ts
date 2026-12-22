import { plural } from "@synthryn/sypi/sdk/host";

export type Severity = "ok" | "concern" | "serious";

/** Asked of the advisor at turn end; the answer's first line carries the severity. */
export const REVIEW_QUESTION =
  "Review this turn's work. Start with one line `Severity: ok`, `Severity: concern` or `Severity: serious` " +
  "(serious: a bug, data loss or a broken requirement), then at most 120 words. Say `ok` if nothing needs doing.";

const RANK: Record<Severity, number> = { ok: 0, concern: 1, serious: 2 };

/** The severity an advisor's review opened with; anything unlabeled reads as `ok` so a vague answer never wakes the agent. */
export function severityOf(text: string): Severity {
  const found = /^\s*severity:\s*(ok|concern|serious)\b/imu.exec(text)?.[1]?.toLowerCase();
  return found === "serious" || found === "concern" ? found : "ok";
}

/** Whether a review of `severity` makes the agent continue under the `continueSeverity` setting. */
export const wakes = (severity: Severity, threshold: "never" | "concern" | "serious"): boolean =>
  threshold !== "never" && RANK[severity] >= RANK[threshold];

/** The first `lines` lines of `text` and how many were left out; 0 lines means no preview limit. */
export function preview(text: string, lines: number): string {
  if (lines <= 0) return text;
  const all = text.split("\n");
  return all.length <= lines
    ? text
    : `${all.slice(0, lines).join("\n")}\n… ${plural(all.length - lines, "more line")}`;
}
