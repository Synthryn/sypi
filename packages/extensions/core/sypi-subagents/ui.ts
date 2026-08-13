/** Host adapter for the package-owned subagent roster editor. */
import * as ExtensionApi from "@synthryn/sypi-coding-agent/extension-api";
import { span, type Fg as Foreground } from "@synthryn/sypi-coding-agent/extension-ui";
import {
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type CancelClaim,
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";

const {
  createAgentPicker,
  createToolsToggle,
  FRAME_GLYPHS,
  gateSubagentOfferedModels,
  getSelectListTheme,
  keyValue,
  legend,
  loadAllSubagentDefinitions,
  mountBoard,
  offeredSubagentModelKeys,
  padTo,
  parseSubagentModelKey,
  Picker,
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
type PickerSelection<Value> = ExtensionApi.PickerSelection<Value>;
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

type OrchestratorModelLevel = "scout" | "builder" | "strong";

export interface OrchestratorModelSelection {
  readonly scout?: string;
  readonly builder?: string;
  readonly strong?: string;
}

interface AvailableModel {
  readonly provider: string;
  readonly id: string;
}

const KEEP_CURRENT_MODEL = "keep current model";
const MODEL_LEVELS: readonly {
  readonly key: OrchestratorModelLevel;
  readonly label: string;
  readonly guidance: string;
  readonly job: string;
  readonly examples: string;
  readonly frequency: string;
}[] = [
  {
    key: "scout",
    label: "scout · fast and efficient",
    guidance: "sonnet/luna-style · kimi/deepseek/glm fast variants",
    job: "maps the code; can make tiny safe edits; cheap",
    examples: "find files · trace a symbol · fix a typo or tiny guard",
    frequency: "often 0-1 per task; safe to call again for a missing fact",
  },
  {
    key: "builder",
    label: "builder · strong coding",
    guidance: "opus/terra-style · choose a capable coding model",
    job: "makes one focused change and proves it",
    examples: "fix one bug · add one test · wire one small feature",
    frequency: "usually one focused lane per change",
  },
  {
    key: "strong",
    label: "specialist + generalist + orchestrator · strongest",
    guidance: "fable/sol or opus/terra level · strongest kimi/deepseek/glm variant",
    job: "specialist solves hard work; generalist owns normal work; orchestrator plans and delegates",
    examples: "debug a race · implement across files · split and verify parallel work",
    frequency: "use when the task earns it; commonly 0-2 calls, orchestrator usually once",
  },
];

const MODEL_LEVEL_ROLES: Readonly<Record<OrchestratorModelLevel, readonly string[]>> = {
  scout: ["scout"],
  builder: ["builder"],
  strong: ["specialist", "generalist", "orchestrator"],
};

async function availableModels(ctx: ExtensionContext): Promise<string[]> {
  try {
    const models = ctx.modelRegistry.getAvailable();
    return [
      ...new Set(models.map((model: AvailableModel) => `${model.provider}/${model.id}`)),
    ].toSorted((left, right) => left.localeCompare(right));
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`orchestrator: available model lookup failed — ${detail}`, "warning");
    return [];
  }
}

type OrchestratorModelLevelInfo = (typeof MODEL_LEVELS)[number];

interface OrchestratorModelLevelsPickerOptions {
  readonly levels: readonly OrchestratorModelLevelInfo[];
  readonly models: readonly string[];
  readonly availableNote: string;
  readonly fg: Foreground;
  readonly done: (selection: OrchestratorModelSelection | undefined) => void;
}

const ORCHESTRATOR_LEVEL_BINDINGS = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      ["\x1b[A", -1],
      ["\x1b[B", 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel",
    action: "move",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "choose",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [
      ["\x1b", 0],
      ["q", 0],
    ],
    keyHint: "esc/q",
    pointers: ["outside"],
    pointerHint: "",
    action: "back",
  },
] as const;

const orchestratorLegend = legend({ bindings: ORCHESTRATOR_LEVEL_BINDINGS });

function createOrchestratorModelLevelsPicker(
  options: OrchestratorModelLevelsPickerOptions,
): Component {
  const { levels, models, availableNote, fg, done } = options;
  const choices = [KEEP_CURRENT_MODEL, ...models];
  const selected = new Map<OrchestratorModelLevel, string>();
  let levelIndex = 0;
  let picker: ExtensionApi.SearchablePicker<string>;

  const finish = (): void => {
    const selection: { scout?: string; builder?: string; strong?: string } = {};
    for (const level of levels) {
      const choice = selected.get(level.key);
      if (choice !== undefined && choice !== KEEP_CURRENT_MODEL) {
        selection[level.key] = choice;
      }
    }
    done(selection);
  };

  const back = (): void => {
    if (levelIndex === 0) {
      done(undefined);
      return;
    }
    levelIndex -= 1;
    replacePicker();
  };

  const advance = (choice: string): void => {
    const level = levels[levelIndex];
    if (level === undefined) {
      finish();
      return;
    }
    selected.set(level.key, choice);
    if (levelIndex === levels.length - 1) finish();
    else {
      levelIndex += 1;
      replacePicker();
    }
  };

  const buildPicker = (): ExtensionApi.SearchablePicker<string> => {
    const level = levels[levelIndex];
    const previousChoice = level === undefined ? undefined : selected.get(level.key);
    return new ExtensionApi.SearchablePicker<string>({
      items: choices.map((value) => ({ value, label: value })),
      theme: getSelectListTheme(),
      maxVisibleRows: Math.min(Math.max(choices.length, 1), 12),
      layout: { regionIdPrefix: "select-item" },
      legend: false,
      noMatches: "no matching configured models",
      ...(previousChoice === undefined ? { selectedIndex: 0 } : { selectedValue: previousChoice }),
      onSelect: (selection): void => advance(selection.value),
      onCancel: back,
    });
  };

  const replacePicker = (): void => {
    const previous = picker;
    picker = buildPicker();
    previous.dispose();
  };

  picker = buildPicker();

  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key" && event.data === "q") {
        back();
        return;
      }
      picker.inputLayer.handleInput(event);
    },
  };
  Object.defineProperty(inputLayer, "pointerPolicy", {
    configurable: true,
    enumerable: true,
    get: () => picker.inputLayer.pointerPolicy,
  });
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: (): boolean => true,
    settle: (): void => back(),
  };

  const introLines = (width: number): string[] => {
    const level = levels[levelIndex];
    if (level === undefined) return [];
    const contentWidth = Math.max(1, width);
    return [
      fg("accent", `level ${levelIndex + 1}/${levels.length} · ${level.label}`),
      ...wrapTextWithAnsi(fg("muted", `recommended: ${level.guidance}`), contentWidth),
      ...wrapTextWithAnsi(fg("muted", `job: ${level.job}`), contentWidth),
      ...wrapTextWithAnsi(fg("muted", `examples: ${level.examples}`), contentWidth),
      ...wrapTextWithAnsi(fg("muted", `when: ${level.frequency}`), contentWidth),
      fg("dim", availableNote),
      "",
    ];
  };

  return {
    get pointerPolicy() {
      return picker.pointerPolicy;
    },
    inputLayer,
    cancelClaim,
    render(width: number, context?: RenderContext): string[] {
      const intro = introLines(width);
      return [...intro, ...picker.render(width, context?.offset(intro.length))];
    },
    handleInput(data: string): void {
      if (data === "q") {
        back();
        return;
      }
      picker.handleInput(data);
    },
    invalidate(): void {
      picker.invalidate();
    },
    dispose(): void {
      picker.dispose();
    },
  };
}

function configuredModelLevels(ctx: ExtensionContext): ReadonlySet<OrchestratorModelLevel> {
  const definitions = loadAllSubagentDefinitions(ctx.cwd, ctx.isProjectTrusted());
  return new Set(
    MODEL_LEVELS.filter((level) =>
      MODEL_LEVEL_ROLES[level.key].some((role) => {
        const model = definitions.get(role)?.model;
        return model !== undefined && model !== "";
      }),
    ).map((level) => level.key),
  );
}

export async function selectOrchestratorModelLevels(
  ctx: ExtensionContext,
): Promise<OrchestratorModelSelection | undefined> {
  const models = await availableModels(ctx);
  const configured = configuredModelLevels(ctx);
  const levels = MODEL_LEVELS.filter((level) => !configured.has(level.key));
  if (levels.length === 0) return {};
  const availableNote =
    models.length === 0
      ? "no configured models found · keep current uses the session model"
      : `${models.length} configured model${models.length === 1 ? "" : "s"} shown below`;
  return mountBoard<OrchestratorModelSelection | undefined>(
    ctx,
    (done, host) =>
      createOrchestratorModelLevelsPicker({
        levels,
        models,
        availableNote,
        fg: host.fg,
        done,
      }),
    {
      height: "centered",
      title: "orchestrator setup",
      legend: orchestratorLegend,
      cancelValue: () => undefined,
    },
  );
}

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
const SIDEBAR_MIN_COLUMNS = 22;
const SIDEBAR_MAX_COLUMNS = 34;
const SQ = FRAME_GLYPHS.square;
const DIVIDER = ` ${SQ.v} `;
const PANE_LABEL = "agents";

export interface AgentSplitPickerOptions {
  readonly items: SelectItem[];
  readonly listTheme: SelectListTheme;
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
  const picker = new Picker<string>({
    items: items.map((item) => ({
      value: item.value,
      label: item.label,
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
    })),
    theme: listTheme,
    maxVisibleRows: 12,
    layout: { regionIdPrefix: "select-item" },
    legend: false,
    onSelect: (selection: PickerSelection<string>): void =>
      done({ kind: "use", name: selection.value }),
    onCancel: (): void => done(undefined),
  });

  const handleKey = (data: string): void => {
    if (data === "b" || data === "e") {
      const selection = picker.getSelection();
      if (selection !== undefined) {
        done({ kind: data === "b" ? "task" : "edit", name: selection.value });
      }
      return;
    }
    if (data === "q") {
      done(undefined);
      return;
    }
    picker.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: picker.inputLayer.pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") {
        handleKey(event.data);
        return;
      }
      picker.inputLayer.handleInput(event);
    },
  };

  const selectedName = (): string => picker.getSelection()?.value ?? "";

  /** The right-pane lines for the currently-selected agent, at `width`. */
  const paneLines = (width: number): string[] => {
    const fact = facts.get(selectedName());
    if (fact === undefined) return [""];
    const rows: KeyValueRow[] = [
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

  const renderSplit = (columns: number, context?: RenderContext): string[] => {
    const sidebar = Math.min(
      SIDEBAR_MAX_COLUMNS,
      Math.max(SIDEBAR_MIN_COLUMNS, Math.floor(columns * 0.38)),
    );
    const right = Math.max(1, columns - sidebar - visibleWidth(DIVIDER));
    const listLines = picker.render(sidebar, context?.offset(1));
    const pane = paneLines(right);
    const rows = Math.max(listLines.length, pane.length);
    const label = `${padTo(fg("accent", PANE_LABEL), sidebar)}${DIVIDER}${fg(
      "dim",
      truncateToWidth(selectedName() === "" ? "details" : selectedName(), right, ""),
    )}`;
    const body: string[] = [];
    for (let index = 0; index < rows; index += 1) {
      body.push(`${padTo(listLines[index] ?? "", sidebar)}${DIVIDER}${pane[index] ?? ""}`);
    }
    return [label, ...body];
  };

  const renderStacked = (columns: number, context?: RenderContext): string[] => [
    ...picker.render(columns, context),
    "",
    ...paneLines(columns),
  ];

  return {
    pointerPolicy: "full",
    render(width: number, context?: RenderContext): string[] {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      return columns < SPLIT_MIN_COLUMNS
        ? renderStacked(columns, context)
        : renderSplit(columns, context);
    },
    handleInput(data: string): void {
      handleKey(data);
    },
    invalidate(): void {
      picker.invalidate();
    },
    cancelClaim: picker.cancelClaim,
    inputLayer,
  };
}
