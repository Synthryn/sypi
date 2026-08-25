import {
  type CancelClaim,
  type Component,
  getKeybindings,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { fitLine } from "./layout.ts";
import { clampLines, visibleWidth } from "./width.ts";

const KEY_TAB = "\t";
const KEY_BACKTAB = "\u001b[Z";
const KEY_LEFT = "\u001b[D";
const KEY_RIGHT = "\u001b[C";
const KEY_UP = "\u001b[A";
const KEY_DOWN = "\u001b[B";
const KEY_ENTER = "\r";
const KEY_NEWLINE = "\n";
const KEY_ESCAPE = "\u001b";
const DEFAULT_SEPARATOR = " · ";

const RESERVED_KEYS = new Set([
  KEY_TAB,
  KEY_BACKTAB,
  KEY_LEFT,
  KEY_RIGHT,
  KEY_UP,
  KEY_DOWN,
  KEY_ENTER,
  KEY_NEWLINE,
  KEY_ESCAPE,
  "q",
]);

export type ActionBarLayout = "bar" | "list";
export type ActionBarInputSignal = "activated" | "cancelled" | "disabled" | "ignored" | "moved";
export type ActionBarLabel<State> = string | ((state: State) => string);
export type ActionBarPredicate<State> = boolean | ((state: State) => boolean);

type ActionBarAvailability<State> =
  | {
      readonly enabled?: ActionBarPredicate<State>;
      readonly disabled?: never;
    }
  | {
      readonly enabled?: never;
      readonly disabled: ActionBarPredicate<State>;
    };

export type ActionBarAction<Value, State> = {
  /** Stable identity for pointer diagnostics and focus reconciliation. */
  readonly id: string;
  readonly value: Value;
  /** Exact terminal input bytes accepted by this action. */
  readonly keys: readonly string[];
  /** Human-readable key names; inferred for ordinary keys when omitted. */
  readonly keyHint?: string;
  readonly label: ActionBarLabel<State>;
} & ActionBarAvailability<State>;

export interface ResolvedActionBarAction<Value, State> {
  readonly action: ActionBarAction<Value, State>;
  readonly value: Value;
  readonly index: number;
  readonly state: State;
  readonly label: string;
  readonly keyHint: string;
  readonly enabled: boolean;
}

export interface ActionBarInvocation<Value, State> extends ResolvedActionBarAction<Value, State> {
  readonly source: "keyboard" | "pointer";
}

export type ActionBarLegend<State> =
  | string
  | readonly string[]
  | ((state: State, width: number) => string | readonly string[]);

export interface ActionBarTheme {
  readonly action?: (text: string) => string;
  readonly focused?: (text: string) => string;
  readonly disabled?: (text: string) => string;
  readonly legend?: (text: string) => string;
  readonly emptyState?: (text: string) => string;
}

export interface ActionBarOptions<Value, State> {
  readonly actions: readonly ActionBarAction<Value, State>[];
  /** Caller-owned state is sampled for every render and activation. */
  readonly getState: () => State;
  readonly onAction: (invocation: ActionBarInvocation<Value, State>) => void;
  readonly onCancel: () => void;
  readonly onFocusChange?: (action: ResolvedActionBarAction<Value, State>) => void;
  readonly onDispose?: () => void;
  readonly initialIndex?: number;
  readonly layout?: ActionBarLayout;
  readonly separator?: string;
  readonly regionIdPrefix?: string;
  readonly emptyState?: string;
  readonly legend?: ActionBarLegend<State> | false;
  readonly theme?: ActionBarTheme;
}

export type ActionListOptions<Value, State> = Omit<ActionBarOptions<Value, State>, "layout">;

interface RenderedAction {
  readonly line: string;
  readonly width: number;
}

interface ActionPlacement {
  readonly index: number;
  readonly row: number;
  readonly column: number;
  readonly width: number;
}

interface ActionLayout {
  readonly lines: readonly string[];
  readonly placements: readonly ActionPlacement[];
}

function dimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function cleanText(value: string, fallback: string): string {
  const cleaned = value.replace(/[\r\n]+/gu, " ").trim();
  return cleaned === "" ? fallback : cleaned;
}

function predicate<State>(value: ActionBarPredicate<State>, state: State): boolean {
  return typeof value === "function" ? value(state) : value;
}

function enabled<Value, State>(action: ActionBarAction<Value, State>, state: State): boolean {
  if (action.enabled !== undefined) return predicate(action.enabled, state);
  if (action.disabled !== undefined) return !predicate(action.disabled, state);
  return true;
}

function keyName(data: string): string {
  if (data === " ") return "space";
  if (data.length === 1) {
    const code = data.charCodeAt(0);
    if (code >= 1 && code <= 26) return `ctrl-${String.fromCharCode(96 + code)}`;
    if (code >= 32 && code !== 127) return data;
  }
  return "key";
}

function actionKeyHint<Value, State>(action: ActionBarAction<Value, State>): string {
  if (action.keyHint !== undefined) return cleanText(action.keyHint, "key");
  const names = [...new Set(action.keys.map(keyName))];
  return names.length === 0 ? "key" : names.join("/");
}

function validateActions<Value, State>(actions: readonly ActionBarAction<Value, State>[]): void {
  const ids = new Set<string>();
  const keys = new Map<string, string>();
  for (const action of actions) {
    const id = action.id.trim();
    if (id === "") throw new Error("tui: action id must not be empty");
    if (ids.has(id)) throw new Error(`tui: duplicate action id ${id}`);
    ids.add(id);
    if (action.keys.length === 0) throw new Error(`tui: action ${id} needs a key binding`);
    for (const key of action.keys) {
      if (key === "") throw new Error(`tui: action ${id} has an empty key binding`);
      if (RESERVED_KEYS.has(key)) {
        throw new Error(`tui: action ${id} uses a reserved navigation or cancel key`);
      }
      const owner = keys.get(key);
      if (owner !== undefined && owner !== id) {
        throw new Error(`tui: action key is shared by ${owner} and ${id}`);
      }
      keys.set(key, id);
    }
  }
}

function candidateThatFits(candidates: readonly string[], width: number): string {
  for (const candidate of candidates) {
    if (candidate !== "" && visibleWidth(candidate) <= width) return candidate;
  }
  return fitLine(candidates.findLast((candidate) => candidate !== "") ?? "", width);
}

/** Typed, caller-state-driven actions for picker and board footers. */
export class ActionBar<Value, State> implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => this.handleTypedInput(event),
  };
  readonly cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !this.cancelled && !this.disposed,
    settle: () => {
      this.cancel();
    },
  };

  private readonly options: ActionBarOptions<Value, State>;
  private readonly actions: readonly ActionBarAction<Value, State>[];
  private readonly layout: ActionBarLayout;
  private readonly regionIdPrefix: string;
  private focusedIndex: number;
  private cancelled = false;
  private disposed = false;

  constructor(options: ActionBarOptions<Value, State>) {
    validateActions(options.actions);
    this.options = options;
    this.actions = [...options.actions];
    this.layout = options.layout ?? "bar";
    this.regionIdPrefix = cleanText(options.regionIdPrefix ?? "action-bar", "action-bar");
    this.focusedIndex = this.normalizeIndex(options.initialIndex ?? 0);
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  get activeIndex(): number {
    return this.focusedIndex;
  }

  getFocusedAction(): ResolvedActionBarAction<Value, State> | undefined {
    if (this.focusedIndex < 0) return undefined;
    const state = this.options.getState();
    return this.resolveAction(this.focusedIndex, state);
  }

  setFocusedIndex(index: number): boolean {
    if (this.disposed || this.actions.length === 0) return false;
    const next = this.normalizeIndex(index);
    if (next === this.focusedIndex) return false;
    this.focusedIndex = next;
    const action = this.getFocusedAction();
    if (action !== undefined) this.options.onFocusChange?.(action);
    return true;
  }

  focusNext(): boolean {
    return this.move(1);
  }

  focusPrevious(): boolean {
    return this.move(-1);
  }

  handleInput(data: string): ActionBarInputSignal {
    if (this.disposed || this.cancelled) return "ignored";
    if (this.isCancel(data)) {
      this.cancel();
      return "cancelled";
    }
    if (data === KEY_ENTER || data === KEY_NEWLINE || this.isConfirm(data)) {
      return this.activate(this.focusedIndex, "keyboard");
    }
    const direction = this.navigationDirection(data);
    if (direction !== 0) return this.move(direction) ? "moved" : "ignored";
    const actionIndex = this.actions.findIndex((action) => action.keys.includes(data));
    if (actionIndex < 0) return "ignored";
    this.setFocusedIndex(actionIndex);
    return this.activate(actionIndex, "keyboard");
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, dimension(rows), context);
  }

  invalidate(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.options.onDispose?.();
  }

  private normalizeIndex(index: number): number {
    if (this.actions.length === 0) return -1;
    if (!Number.isFinite(index)) return 0;
    return Math.min(Math.max(0, Math.trunc(index)), this.actions.length - 1);
  }

  private move(direction: -1 | 1): boolean {
    if (this.disposed || this.actions.length < 2) return false;
    const current = Math.max(0, this.focusedIndex);
    return this.setFocusedIndex((current + direction + this.actions.length) % this.actions.length);
  }

  private resolveAction(
    index: number,
    state: State,
  ): ResolvedActionBarAction<Value, State> | undefined {
    const action = this.actions[index];
    if (action === undefined) return undefined;
    const rawLabel = typeof action.label === "function" ? action.label(state) : action.label;
    return {
      action,
      value: action.value,
      index,
      state,
      label: cleanText(rawLabel, action.id),
      keyHint: actionKeyHint(action),
      enabled: enabled(action, state),
    };
  }

  private resolveActions(state: State): readonly ResolvedActionBarAction<Value, State>[] {
    return this.actions.flatMap((_, index) => {
      const action = this.resolveAction(index, state);
      return action === undefined ? [] : [action];
    });
  }

  private activate(index: number, source: "keyboard" | "pointer"): ActionBarInputSignal {
    if (this.disposed || this.cancelled || index < 0) return "ignored";
    const state = this.options.getState();
    const action = this.resolveAction(index, state);
    if (action === undefined) return "ignored";
    if (!action.enabled) return "disabled";
    this.options.onAction({ ...action, source });
    return "activated";
  }

  private cancel(): void {
    if (this.cancelled || this.disposed) return;
    this.cancelled = true;
    this.options.onCancel();
  }

  private isCancel(data: string): boolean {
    return (
      data === "q" || data === KEY_ESCAPE || getKeybindings().matches(data, "tui.select.cancel")
    );
  }

  private isConfirm(data: string): boolean {
    return getKeybindings().matches(data, "tui.select.confirm");
  }

  private navigationDirection(data: string): -1 | 0 | 1 {
    if (data === KEY_TAB || data === KEY_RIGHT || data === KEY_DOWN) return 1;
    if (data === KEY_BACKTAB || data === KEY_LEFT || data === KEY_UP) return -1;
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.down")) return 1;
    if (keybindings.matches(data, "tui.select.up")) return -1;
    return 0;
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const columns = dimension(width);
    const state = this.options.getState();
    const actions = this.resolveActions(state);
    const actionLayout = this.actionLayout(actions, columns);
    const legend = this.renderLegend(state, actions, columns);
    if (rows === undefined) {
      this.publishPlacements(actionLayout.placements, 0, actionLayout.lines.length, context);
      return clampLines([...actionLayout.lines, ...legend], columns);
    }

    const visibleLegend = rows > 1 ? legend.slice(0, rows - 1) : [];
    const actionBudget = Math.max(1, rows - visibleLegend.length);
    const actionStart = this.actionWindowStart(actionLayout, actionBudget);
    const visibleActions = actionLayout.lines.slice(actionStart, actionStart + actionBudget);
    this.publishPlacements(
      actionLayout.placements,
      actionStart,
      actionStart + visibleActions.length,
      context,
    );
    return clampLines([...visibleActions, ...visibleLegend].slice(0, rows), columns);
  }

  private actionLayout(
    actions: readonly ResolvedActionBarAction<Value, State>[],
    width: number,
  ): ActionLayout {
    if (actions.length === 0) {
      const empty = cleanText(
        this.options.emptyState ?? "no actions available",
        "no actions available",
      );
      const styled = this.options.theme?.emptyState?.(empty) ?? empty;
      return { lines: [fitLine(styled, width)], placements: [] };
    }
    const rendered = actions.map((action) => this.renderAction(action, width));
    return this.layout === "list" ? this.listLayout(rendered) : this.barLayout(rendered, width);
  }

  private renderAction(
    action: ResolvedActionBarAction<Value, State>,
    width: number,
  ): RenderedAction {
    const marker = action.index === this.focusedIndex ? "> " : "  ";
    const suffix = action.enabled ? "" : " (disabled)";
    const raw = `${marker}[${action.keyHint}] ${action.label}${suffix}`;
    const base = this.options.theme?.action?.(raw) ?? raw;
    const styled = action.enabled
      ? action.index === this.focusedIndex
        ? (this.options.theme?.focused?.(base) ?? base)
        : base
      : (this.options.theme?.disabled?.(base) ?? base);
    const line = fitLine(styled, width);
    return { line, width: Math.max(1, visibleWidth(line)) };
  }

  private listLayout(actions: readonly RenderedAction[]): ActionLayout {
    return {
      lines: actions.map((action) => action.line),
      placements: actions.map((action, index) => ({
        index,
        row: index,
        column: 0,
        width: action.width,
      })),
    };
  }

  private barLayout(actions: readonly RenderedAction[], width: number): ActionLayout {
    const requestedSeparator = (this.options.separator ?? DEFAULT_SEPARATOR).replace(
      /[\r\n]+/gu,
      " ",
    );
    const separator =
      visibleWidth(requestedSeparator) === 0 ? DEFAULT_SEPARATOR : requestedSeparator;
    const separatorWidth = visibleWidth(separator);
    const lines: string[] = [];
    const placements: ActionPlacement[] = [];
    let line = "";
    let row = 0;
    let column = 0;
    actions.forEach((action, index) => {
      const gap = line === "" ? "" : separator;
      const gapWidth = line === "" ? 0 : separatorWidth;
      if (line !== "" && column + gapWidth + action.width > width) {
        lines.push(line);
        line = "";
        row += 1;
        column = 0;
      }
      const actualGap = line === "" ? "" : gap;
      const actualGapWidth = line === "" ? 0 : gapWidth;
      line += `${actualGap}${action.line}`;
      column += actualGapWidth;
      placements.push({ index, row, column, width: action.width });
      column += action.width;
    });
    if (line !== "") lines.push(line);
    return { lines, placements };
  }

  private actionWindowStart(layout: ActionLayout, rows: number): number {
    if (layout.lines.length <= rows) return 0;
    const focusedRow =
      layout.placements.find((placement) => placement.index === this.focusedIndex)?.row ?? 0;
    const centered = focusedRow - Math.floor(rows / 2);
    return Math.min(Math.max(0, centered), Math.max(0, layout.lines.length - rows));
  }

  private publishPlacements(
    placements: readonly ActionPlacement[],
    startRow: number,
    endRow: number,
    context: RenderContext | undefined,
  ): void {
    if (context === undefined) return;
    for (const placement of placements) {
      if (placement.row < startRow || placement.row >= endRow) continue;
      context.publish({
        id: `${this.regionIdPrefix}-${this.actions[placement.index]?.id ?? placement.index}`,
        column: placement.column,
        row: placement.row - startRow,
        width: placement.width,
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handlePointer(placement.index, intent),
      });
    }
  }

  private handlePointer(index: number, intent: PointerIntent): void {
    if (intent.copyMode === true || this.disposed || this.cancelled) return;
    if (intent.kind === "dismiss") {
      this.cancel();
      return;
    }
    if (intent.kind === "scroll") {
      this.move(intent.delta);
      return;
    }
    if (intent.kind === "hover") {
      this.setFocusedIndex(index);
      return;
    }
    if (intent.kind === "activate") {
      this.setFocusedIndex(index);
      this.activate(index, "pointer");
    }
  }

  private renderLegend(
    state: State,
    actions: readonly ResolvedActionBarAction<Value, State>[],
    width: number,
  ): string[] {
    const option = this.options.legend;
    if (option === false) return [];
    const rendered =
      typeof option === "function"
        ? option(state, width)
        : (option ?? this.defaultLegend(actions, width));
    const lines = typeof rendered === "string" ? [rendered] : [...rendered];
    return lines
      .map((line) => cleanText(line, ""))
      .filter((line) => line !== "")
      .map((line) => {
        const styled = this.options.theme?.legend?.(line) ?? line;
        return fitLine(styled, width);
      });
  }

  private defaultLegend(
    actions: readonly ResolvedActionBarAction<Value, State>[],
    width: number,
  ): string {
    const available = actions.filter((action) => action.enabled);
    const withPointer = available.map((action) => `${action.keyHint}/click ${action.label}`);
    const keyboard = available.map((action) => `${action.keyHint} ${action.label}`);
    const bare = available.map((action) => action.keyHint);
    return candidateThatFits(
      [
        [...withPointer, "q/esc/click outside close"].join(DEFAULT_SEPARATOR),
        [...keyboard, "q/esc close"].join(DEFAULT_SEPARATOR),
        [...bare, "q/esc"].join(" "),
        "q/esc/click outside",
        "q/esc close",
        "q/esc",
        "esc",
        "q",
      ],
      width,
    );
  }
}

/** Vertical action rows with the same typed interaction contract as ActionBar. */
export class ActionList<Value, State> extends ActionBar<Value, State> {
  constructor(options: ActionListOptions<Value, State>) {
    super({ ...options, layout: "list" });
  }
}
