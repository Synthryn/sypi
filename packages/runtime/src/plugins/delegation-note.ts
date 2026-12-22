import type { DelegationStrength } from "../service/application/child-delegation-policy.ts";

// How readily the model hands work to subagents; balanced adds nothing.
const NOTE: Record<DelegationStrength, string> = {
  low: " Delegate only work that is large and clearly separate; do small tasks yourself.",
  balanced: "",
  high: " Delegate every separable piece of work, in parallel where you can, and keep your own turns for coordinating.",
};

const DIRECTOR =
  " Director mode is on: do not do the work yourself. Assign each separable task to a worker with detached:true, send a worker more instructions with agent-message, wait for results with agent-collect, then combine them and answer. Workers keep running after your turn; a result you have not collected arrives later as a message.";

let strength: DelegationStrength = "balanced";
let director = false;

export function setDelegationStrength(value: DelegationStrength): void {
  strength = value;
}

export function setDirectorMode(value: boolean): void {
  director = value;
}

export function withDelegationNote(
  key: { readonly packageId: string; readonly contributionId: string },
  description: string,
): string {
  return key.packageId === "subagents" && key.contributionId === "delegate-tool"
    ? description + NOTE[strength] + (director ? DIRECTOR : "")
    : description;
}
