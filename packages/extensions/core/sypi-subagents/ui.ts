/** Host adapter for the package-owned subagent roster editor. */
import * as ExtensionApi from "@synthryn/sypi-coding-agent/extension-api";
import { span, type Fg as Foreground } from "@synthryn/sypi-coding-agent/extension-ui";
import {
  wrapTextWithAnsi,
  type Component,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";

const {
  createAgentPicker,
  createToolsToggle,
  ActionBar,
  fitLine,
  FRAME_GLYPHS,
  gateSubagentOfferedModels,
  keyValue,
  ListDetail,
  offeredSubagentModelKeys,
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
} = ExtensionApi;
type AgentAction = ExtensionApi.AgentAction;
type ExtensionContext = ExtensionApi.ExtensionContext;
type KeyValueRow = ExtensionApi.KeyValueRow;
type SubagentRoleConfig = ExtensionApi.SubagentRoleConfig;
type SubagentRosterUiHost = ExtensionApi.SubagentRosterUiHost;
type ToolsEditor = ExtensionApi.ToolsEditor;
type ToolsPickResult = ExtensionApi.ToolsPickResult;
type ToolsPickScope = ExtensionApi.ToolsPickScope;

export {
  createAgentPicker,
  createToolsToggle,
  PICKER_HINT,
  toolsToggleChrome,
  type AgentAction,
  type ToolsEditor,
  type ToolsPickResult,
  type ToolsPickScope,
};
export const parseModelKey = parseSubagentModelKey;
export { selectOrchestratorModelLevels, type OrchestratorModelSelection } from "./model-levels.ts";

const host: SubagentRosterUiHost = {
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
export function offeredModelKeys(
  registry: readonly { provider: string; id: string }[],
  config: SubagentRoleConfig,
  auth: ReturnType<typeof readSubagentAuthMap>,
  now: number,
): string[] {
  return offeredSubagentModelKeys(host, registry, config, auth, now);
}
function withRosterTools(editor: ToolsEditor): ToolsEditor {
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
export async function editRole(
  ctx: ExtensionContext,
  profile: string,
  roleId: ExtensionApi.SubagentRoleId,
  toolsEditor?: ToolsEditor,
): Promise<void> {
  if (!(SUBAGENT_ROLE_IDS as readonly string[]).includes(roleId)) {
    ctx.ui.notify(`roster: ${roleId} is a retired role`, "warning");
    return;
  }
  await rosterEditor.editRole(
    ctx,
    profile,
    roleId,
    toolsEditor === undefined ? undefined : withRosterTools(toolsEditor),
  );
}
export function rosterTableText(profile: string): string {
  return rosterEditor.rosterTableText(profile);
}
export async function editRoster(ctx: ExtensionContext): Promise<void> {
  await rosterEditor.editRoster(ctx, resolveActiveProfileName(ctx.cwd));
}

/**
 * The two-pane `/agents` roster board.
 *
 * Left: the agent selector list (the only interactive side). Right: a
 * persistent info pane for the selected agent — description, fallback,
 * model, effort, tools, source — the settings-style split the old
 * hover-details block became. The pane tracks the list selection at render
 * time, so keyboard moves and pointer hovers repaint it alike. On narrow
 * terminals the split collapses to a stacked list-then-pane layout.
 */

/** Read-only facts the right pane shows for one agent. */
export interface AgentPaneFacts {
  readonly name: string;
  readonly description: string;
  readonly fallback: string;
  readonly model: string;
  readonly effort: string;
  readonly tools: string;
  readonly source: string;
}

/** Below this the split collapses to a stacked list-then-pane layout. */
const SPLIT_MIN_COLUMNS = 52;
const SQ = FRAME_GLYPHS.square;
const PANE_LABEL = "agents";
type RosterAction = "task" | "edit";

const ROSTER_ACTIONS = [
  {
    id: "task",
    value: "task",
    keys: ["b"],
    keyHint: "b",
    label: "background task",
  },
  {
    id: "edit",
    value: "edit",
    keys: ["e"],
    keyHint: "e",
    label: "edit role",
  },
] as const satisfies readonly ExtensionApi.ActionBarAction<RosterAction, undefined>[];
const ROSTER_ACTION_KEYS: ReadonlySet<string> = new Set(
  ROSTER_ACTIONS.flatMap((action) => action.keys),
);

function terminalColumns(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

export interface AgentSplitPickerOptions {
  readonly items: readonly ExtensionApi.PickerItem<string>[];
  readonly listTheme: ExtensionApi.PickerTheme;
  /** Theme-bound foreground painter for the pane rows (real or test stub). */
  readonly fg: Foreground;
  /** Per-agent pane facts, keyed by agent name. */
  readonly facts: ReadonlyMap<string, AgentPaneFacts>;
  readonly done: (action: AgentAction | undefined) => void;
}

/**
 * Two-pane agent roster picker: enter "becomes" the hovered agent, `b`
 * spawns it as a background task, `e` edits its role. Esc or q cancels. The
 * right pane renders the hovered agent's settings — persistent, not hover.
 */
export function createAgentSplitPicker(options: AgentSplitPickerOptions): Component {
  const { items, listTheme, fg, facts, done } = options;
  let layoutWidth = 1;
  const paneLines = (
    selection: ExtensionApi.ListDetailSelection<string>,
    detail: ExtensionApi.ListDetailRenderContext,
  ): string[] => {
    const fact = facts.get(selection.value);
    if (fact === undefined) return [fg("muted", "no agent details")];
    const split = layoutWidth >= SPLIT_MIN_COLUMNS;
    const contentWidth = Math.max(1, detail.columns - (split ? 2 : 0));
    const rows: KeyValueRow[] = [
      { label: span("dim", "fallback"), value: span("dim", fact.fallback) },
      { label: span("dim", "model"), value: span("dim", fact.model) },
      { label: span("dim", "effort"), value: span("dim", fact.effort) },
      { label: span("dim", "tools"), value: span("dim", fact.tools) },
      { label: span("dim", "source"), value: span("dim", fact.source) },
    ];
    const lines = [
      fg("accent", fitLine(fact.name, contentWidth)),
      ...wrapTextWithAnsi(fg("muted", fact.description), contentWidth),
      "",
      ...keyValue(rows, fg, { gap: 1 })(contentWidth),
    ];
    return split
      ? lines.map((line) => fitLine(`${SQ.v} ${line}`, detail.columns))
      : lines.map((line) => fitLine(line, detail.columns));
  };

  const roster = new ListDetail<string>({
    id: "agent-roster",
    items,
    listTitle: PANE_LABEL,
    listEmptyState: "no agents available",
    listLegend: false,
    listTheme,
    listLayout: { regionIdPrefix: "select-item" },
    maxVisibleRows: 12,
    detailEmptyState: "no agent selected",
    breakpoint: SPLIT_MIN_COLUMNS,
    narrowMode: "stack",
    renderDetail: paneLines,
    onSelect: (selection): void => done({ kind: "use", name: selection.value }),
    onCancel: (): void => done(undefined),
  });

  const actions = new ActionBar<RosterAction, undefined>({
    actions: ROSTER_ACTIONS,
    getState: (): undefined => undefined,
    onAction: ({ value }): void => {
      const selection = roster.getSelection();
      if (selection !== undefined) done({ kind: value, name: selection.value });
    },
    onCancel: (): void => done(undefined),
    regionIdPrefix: "agent-roster-action",
    legend: false,
    theme: {
      action: (text): string => fg("dim", text),
      focused: (text): string => fg("accent", text),
      disabled: (text): string => fg("muted", text),
    },
  });

  const routeKey = (data: string): void => {
    if (ROSTER_ACTION_KEYS.has(data)) actions.handleInput(data);
    else roster.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    get pointerPolicy() {
      return roster.inputLayer.pointerPolicy;
    },
    get wantsKeyRelease() {
      return roster.inputLayer.wantsKeyRelease ?? false;
    },
    get directPointer() {
      return roster.inputLayer.directPointer ?? false;
    },
    handleInput: (event): void => {
      if (event.type === "key") routeKey(event.data);
      else roster.inputLayer.handleInput(event);
    },
  };

  const renderSurface = (
    width: number,
    rows: number | undefined,
    context?: RenderContext,
  ): string[] => {
    const columns = terminalColumns(width);
    if (layoutWidth !== columns) {
      layoutWidth = columns;
      roster.invalidate();
    }
    if (rows === undefined) {
      const body = roster.render(columns, context);
      const footer = actions.render(columns, context?.offset(body.length + 1));
      return [...body, "", ...footer];
    }
    const visibleRows = Number.isFinite(rows) ? Math.max(0, Math.floor(rows)) : 0;
    if (visibleRows === 0) return [];
    const footerRows =
      visibleRows >= 3 ? Math.min(actions.render(columns).length, visibleRows - 2) : 0;
    const spacerRows = footerRows > 0 ? 1 : 0;
    const bodyRows = visibleRows - footerRows - spacerRows;
    const body = roster.renderViewport(columns, bodyRows, context);
    if (footerRows === 0) return body;
    const footer = actions.renderViewport(
      columns,
      footerRows,
      context?.offset(body.length + spacerRows),
    );
    return [...body, "", ...footer].slice(0, visibleRows);
  };

  return {
    get pointerPolicy() {
      return inputLayer.pointerPolicy;
    },
    render(width: number, context?: RenderContext): string[] {
      return renderSurface(width, undefined, context);
    },
    renderViewport(width: number, rows: number, context?: RenderContext): string[] {
      return renderSurface(width, rows, context);
    },
    handleInput(data: string): void {
      routeKey(data);
    },
    invalidate(): void {
      roster.invalidate();
      actions.invalidate();
    },
    dispose(): void {
      roster.dispose();
      actions.dispose();
    },
    cancelClaim: roster.cancelClaim,
    inputLayer,
  };
}
