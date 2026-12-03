import type { DelegationStrength } from "../service/application/child-delegation-policy.ts";

/** One sentence that sets how readily the model hands work to subagents; balanced adds none. */
const NOTE: Record<DelegationStrength, string> = {
  low: " Delegate only work that is large and clearly separate; do small tasks yourself.",
  balanced: "",
  high: " Delegate every separable piece of work, in parallel where you can, and keep your own turns for coordinating.",
};

let strength: DelegationStrength = "balanced";

/** Set from the user's `subagents.delegation` setting whenever the client sends its policy. */
export function setDelegationStrength(value: DelegationStrength): void {
  strength = value;
}

/** The subagents package's delegate tool carries the strength sentence; every other tool is unchanged. */
export function withDelegationNote(
  key: { readonly packageId: string; readonly contributionId: string },
  description: string,
): string {
  return key.packageId === "subagents" && key.contributionId === "delegate-tool"
    ? description + NOTE[strength]
    : description;
}
