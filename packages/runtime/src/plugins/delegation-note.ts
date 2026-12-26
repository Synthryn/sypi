import type { FileToolCall } from "../agent/file-tool-prepare.ts";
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

const isDelegateKey = (key: {
  readonly packageId: string;
  readonly contributionId: string;
}): boolean => key.packageId === "subagents" && key.contributionId === "delegate-tool";

/** Whether a model's call starts subagents; such calls of one reply run at the same time. */
export const isSubagentCall = (call: FileToolCall): boolean =>
  call.kind === "mcp-tool" && "plugin" in call.binding && isDelegateKey(call.binding.plugin.key);

export function withDelegationNote(
  key: { readonly packageId: string; readonly contributionId: string },
  description: string,
): string {
  return isDelegateKey(key)
    ? description + NOTE[strength] + (director ? DIRECTOR : "")
    : description;
}
