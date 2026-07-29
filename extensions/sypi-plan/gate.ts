/**
 * sypi-plan/gate — the draft-plan tool gate. While a plan is in draft, file
 * mutation is blocked in code rather than by prompt instruction: the direct
 * mutating tools are refused outright, and a bash command is refused when the
 * sandbox write scan flags a write target. Pure decision logic; index.ts owns
 * the hook and the live plan state.
 */
import { analyzeWriteIntent } from "../../core/sandbox/analyze.ts";

export interface DraftBlock {
  block: true;
  reason: string;
}

/** Tools that mutate files directly — refused outright while a draft is open. */
const MUTATING_TOOLS = new Set(["edit", "write", "ast_edit", "apply_patch"]);

const REMEDY =
  "The plan is awaiting the user's review — ask them to approve it (/plan), call " +
  "plan op:approve once they have, or plan op:clear to abandon planning.";

/**
 * Decide one tool call while a draft plan is open: block a mutating tool or a
 * bash command with detected write intent, let everything else through. The
 * bash scan runs the sandbox heuristic with no allowed roots so every write
 * target counts, keeping read-only exploration available; it can miss a
 * wrapped or exotic command, so the mutating-tool set is the enforced floor.
 */
export function gateDraftToolCall(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
): DraftBlock | undefined {
  if (MUTATING_TOOLS.has(toolName)) {
    return {
      block: true,
      reason: `plan gate: ${toolName} is blocked while the plan is a draft. ${REMEDY}`,
    };
  }
  if (toolName !== "bash") return undefined;
  const command = input["command"];
  if (typeof command !== "string") return undefined;
  const intent = analyzeWriteIntent(command, cwd, [])[0];
  if (intent === undefined) return undefined;
  return {
    block: true,
    reason:
      `plan gate: this command writes (${intent.reason}) while the plan is a draft — ` +
      `read-only commands are fine. ${REMEDY}`,
  };
}
