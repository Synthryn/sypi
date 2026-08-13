/** Session-local interaction mode controlled by Shift+Tab in the interactive UI. */
export type SessionMode = "normal" | "plan" | "auto";

const SESSION_MODE_CYCLE: readonly SessionMode[] = ["normal", "plan", "auto"];
const MUTATING_TOOL_NAMES = new Set(["bash", "edit", "write", "apply-patch", "hashline"]);

/** The next state in the fixed Normal -> Plan -> Auto -> Normal cycle. */
export function nextSessionMode(mode: SessionMode): SessionMode {
  const index = SESSION_MODE_CYCLE.indexOf(mode);
  return SESSION_MODE_CYCLE[(index + 1) % SESSION_MODE_CYCLE.length] ?? "normal";
}

/** True for tool names whose call mutates state (edit/write/bash side effects). */
export function isMutatingTool(toolName: string): boolean {
  return MUTATING_TOOL_NAMES.has(toolName);
}
