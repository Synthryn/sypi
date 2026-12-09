import type { Node } from "./cards.ts";
import { checkSummary } from "./render.ts";
import { overall, type Check } from "./models.ts";

/** Node ids carry the inserted text and may not exceed 240 bytes. */
const ID_BYTES = 240;

export interface Green {
  /** True when every check passed: the loop ends. */
  readonly done: boolean;
  readonly status: string;
  /** Present only when something failed: the button that hands the fix loop to the agent. */
  readonly fix?: Node;
}

const bytes = (value: string) => new TextEncoder().encode(value).length;
function prompt(number: number, failing: readonly string[]): string {
  const head = `Make CI green on PR #${number}. Fix the cause of each failing check, push, then re-run github.pr.checks and repeat until every check passes; do not stop after one fix. Failing:`;
  const names = failing.map((name) => name.slice(0, 40));
  const make = (keep: number) =>
    `${head} ${names.slice(0, keep).join(", ")}${keep < names.length ? ", …" : ""}`;
  let keep = names.length;
  while (keep > 1 && bytes(`client:insert:${make(keep)}`) > ID_BYTES) keep--;
  return make(keep);
}

/**
 * One step of /green: stops on success, waits on pending, and on failure offers the agent
 * the instruction to fix and check again. The agent, not the plugin, iterates.
 */
export function greenStep(number: number, checks: readonly Check[]): Green {
  const state = overall(checks);
  const status = `#${number}: ${checkSummary(state, checks)}`;
  if (state === "success") return { done: true, status: `${status}. CI is green.` };
  if (state === null || state === "pending" || state === "warning")
    return { done: false, status: `${status}. Run /green again when the checks finish.` };
  const failing = checks.filter((c) => c.state === "failure").map((c) => c.name);
  return {
    done: false,
    status,
    fix: {
      kind: "button",
      nodeId: `client:insert:${prompt(number, failing)}`,
      label: "Ask the agent to make CI green",
    },
  };
}
