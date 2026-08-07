/** Host adapter for the package-owned subagent roster editor. */
// oxlint-disable-next-line import/named -- oxlint cannot trace this named re-export through the compiled extension-api barrel in a .js file; the export exists at runtime and the .ts source passes
// oxlint-disable import/named -- oxlint cannot trace these named re-exports through the compiled extension-api barrel in a .js file; the exports exist at runtime and the .ts source passes
import {
  createAgentPicker,
  createToolsToggle,
  FRAME_GLYPHS,
  gateSubagentOfferedModels,
  keyValue,
  offeredSubagentModelKeys,
  padTo,
  parseSubagentModelKey,
  PICKER_HINT,
  parseSubagentRosterTools,
  readSubagentAuthMap,
  readSubagentRosterFile,
  readSubagentRosterPrefs,
  resolveActiveProfileName,
  rewriteSubagentRosterTools,
  setSubagentRoleOverride,
  SubagentRosterEditor,
  SUBAGENT_ROLE_IDS,
  subagentProviderAuthed,
  toolsToggleChrome,
  updateSubagentRosterPrefs,
} from "@synthryn/sypi-coding-agent/extension-api";
import { span } from "@synthryn/sypi-coding-agent/extension-ui";
import { SelectList, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
export { createAgentPicker, createToolsToggle, PICKER_HINT, toolsToggleChrome };
export const parseModelKey = parseSubagentModelKey;
const host = {
  roleIds: SUBAGENT_ROLE_IDS,
  effortLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  readPrefs: readSubagentRosterPrefs,
  updatePrefs: updateSubagentRosterPrefs,
  setRoleOverride: setSubagentRoleOverride,
  readAuth: readSubagentAuthMap,
  providerAuthed: subagentProviderAuthed,
  offeredModels: gateSubagentOfferedModels,
};
const rosterEditor = new SubagentRosterEditor(host);
export function offeredModelKeys(registry, config, auth, now) {
  return offeredSubagentModelKeys(host, registry, config, auth, now);
}
function withRosterTools(editor) {
  return {
    ...editor,
    readRole: (fileName) => {
      return readSubagentRosterFile(fileName);
    },
    parseTools: (text, _roleId) => {
      try {
        return parseSubagentRosterTools(text);
      } catch {
        return undefined;
      }
    },
    rewriteTools: rewriteSubagentRosterTools,
  };
}
export async function editRole(ctx, profile, roleId, toolsEditor) {
  await rosterEditor.editRole(
    ctx,
    profile,
    roleId,
    toolsEditor === undefined ? undefined : withRosterTools(toolsEditor),
  );
}
export function rosterTableText(profile) {
  return rosterEditor.rosterTableText(profile);
}
export async function editRoster(ctx) {
  await rosterEditor.editRoster(ctx, resolveActiveProfileName(ctx.cwd));
}
/** Below this the split collapses to a stacked list-then-pane layout. */
const SPLIT_MIN_COLUMNS = 52;
const SIDEBAR_MIN_COLUMNS = 22;
const SIDEBAR_MAX_COLUMNS = 34;
const SQ = FRAME_GLYPHS.square;
const DIVIDER = ` ${SQ.v} `;
const PANE_LABEL = "agents";
/**
 * Two-pane agent roster picker: enter "becomes" the hovered agent, `b`
 * spawns it as a background task, `e` edits its role. Esc or q cancels. The
 * right pane renders the hovered agent's settings — persistent, not hover.
 */
export function createAgentSplitPicker(options) {
  const { items, listTheme, fg, facts, done } = options;
  const list = new SelectList(items, 12, listTheme);
  list.onSelect = (item) => done({ kind: "use", name: item.value });
  list.onCancel = () => done(undefined);
  const selectedName = () => list.getSelectedItem()?.value ?? "";
  /** The right-pane lines for the currently-selected agent, at `width`. */
  const paneLines = (width) => {
    const fact = facts.get(selectedName());
    if (fact === undefined) return [""];
    const rows = [
      { label: span("dim", "fallback"), value: span("dim", fact.fallback) },
      { label: span("dim", "model"), value: span("dim", fact.model) },
      { label: span("dim", "effort"), value: span("dim", fact.effort) },
      { label: span("dim", "tools"), value: span("dim", fact.tools) },
      { label: span("dim", "source"), value: span("dim", fact.source) },
    ];
    return [
      fg("accent", truncateToWidth(fact.name, width, "")),
      ...wrapTextWithAnsi(fg("muted", fact.description), width),
      "",
      ...keyValue(rows, fg, { gap: 1 })(width),
    ];
  };
  const renderSplit = (columns) => {
    const sidebar = Math.min(
      SIDEBAR_MAX_COLUMNS,
      Math.max(SIDEBAR_MIN_COLUMNS, Math.floor(columns * 0.38)),
    );
    const right = Math.max(1, columns - sidebar - visibleWidth(DIVIDER));
    const listLines = list.render(sidebar);
    const pane = paneLines(right);
    const rows = Math.max(listLines.length, pane.length);
    const label = `${padTo(fg("accent", PANE_LABEL), sidebar)}${DIVIDER}${fg("dim", truncateToWidth(selectedName() === "" ? "details" : selectedName(), right, ""))}`;
    const body = [];
    for (let index = 0; index < rows; index += 1) {
      body.push(`${padTo(listLines[index] ?? "", sidebar)}${DIVIDER}${pane[index] ?? ""}`);
    }
    return [label, ...body];
  };
  const renderStacked = (columns) => [...list.render(columns), "", ...paneLines(columns)];
  return {
    render(width) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      return columns < SPLIT_MIN_COLUMNS ? renderStacked(columns) : renderSplit(columns);
    },
    handleInput(data) {
      if (data === "b" || data === "e") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: data === "b" ? "task" : "edit", name: item.value });
        return;
      }
      if (data === "q") {
        done(undefined);
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      list.invalidate();
    },
  };
}
