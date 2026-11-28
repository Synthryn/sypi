import type { Configuration, StatusState, Tone } from "./config.ts";
import type { Check, CheckState } from "./models.ts";

export interface Chip {
  readonly text: string;
  readonly tone: Tone;
}

/** The status line's text and tone for a commit's checks; empty text hides the segment. */
export function chip(
  config: Configuration,
  found: { state: CheckState | null; checks: readonly Check[] } | null,
): Chip {
  if (config.status === "off" || !found?.state) return { text: "", tone: "neutral" };
  const { state } = found;
  const label = config.statusLabel;
  if (config.status === "state")
    return { text: `${label} ${config.statusWords[state]}`, tone: config.statusTones[state] };
  const counts = (["success", "failure", "pending", "warning"] as StatusState[])
    .map(
      (wanted) => [wanted, found.checks.filter((entry) => entry.state === wanted).length] as const,
    )
    .filter(([, n]) => n > 0)
    .map(([wanted, n]) => `${n} ${config.statusWords[wanted]}`);
  return {
    text: `${label} ${counts.length > 0 ? counts.join(" · ") : config.statusWords[state]}`,
    tone: config.statusTones[state],
  };
}
