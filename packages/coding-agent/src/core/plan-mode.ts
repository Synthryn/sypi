/**
 * Plan (read-only) mode: a session-local permission gate state.
 *
 * When active, the tool authority denies mutating tool calls (see
 * `isMutatingTool`) while read-only tools keep working. The mode is process
 * state, not persisted profile state, and toggles mid-session via the
 * interactive TUI's Shift+Tab binding. The statusline HUD reads it live at
 * render time, so a change only needs a re-render to appear.
 */

const MUTATING_TOOL_NAMES = new Set(["bash", "edit", "write", "apply-patch", "hashline"]);

let planMode = false;

/** Turn plan mode on/off. Returns whether the value actually changed. */
export function setPlanMode(on: boolean): boolean {
  const changed = planMode !== on;
  planMode = on;
  return changed;
}

/** Whether plan (read-only) mode is currently active. */
export function isPlanMode(): boolean {
  return planMode;
}

/** True for tool names whose call mutates state (edit/write/bash side effects). */
export function isMutatingTool(toolName: string): boolean {
  return MUTATING_TOOL_NAMES.has(toolName);
}
