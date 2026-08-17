import {
  createElement,
  mount,
  type AppSource,
  type MountedSnapshot,
  type MountResult,
  type UIElement,
} from "@sytui/jsx";
import { getKeybindings } from "./keybindings.ts";
import type { TuiInputEvent, TuiInputLayer } from "./input-authority.ts";
import type { PointerIntent, RenderContext } from "./pointer-regions.ts";
import {
  type SettingItem,
  type SettingsListOptions,
  type SettingsListTheme,
} from "./components/settings-list.ts";
import type { Component } from "./tui.ts";
import {
  settingsListHintLines,
  settingsRetryHintLines,
  type SettingsListHintAction,
  type SettingsListHintRoutes,
} from "./settings-list-hints.ts";
import { extractAnsiCode, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "./utils.ts";

const DEFAULT_VIEWPORT_WIDTH = 80;
const MAX_VIEWPORT_WIDTH = 240;
const MAX_SURFACE_ITEMS = 256;
const MAX_VISIBLE_ITEMS = 64;
const MAX_VALUES_PER_ITEM = 32;
const MAX_ITEM_ID_LENGTH = 128;
const MAX_LABEL_LENGTH = 160;
const MAX_VALUE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 512;
const MAX_GROUP_LENGTH = 96;
const MAX_GROUP_SPACING = 4;
const MAX_SURFACE_ERROR_LENGTH = 64;
const MAX_THEME_OUTPUT_LENGTH = 1024;
const ACTION_DEADLINE_MS = 30_000;

export type SyTuiSettingsSurfaceErrorCode =
  | "invalid-options"
  | "mount-failed"
  | "render-failed"
  | "command-failed"
  | "cancel-failed"
  | "restore-failed"
  | "dispose-failed";

export type SyTuiSettingsSurfaceRecovery = "preserved" | "reloaded" | "disabled";

/** A stable, redacted error exposed by the public SyTUI settings adapter. */
export class SyTuiSettingsSurfaceError extends Error {
  readonly name = "SyTuiSettingsSurfaceError";
  readonly code: SyTuiSettingsSurfaceErrorCode;
  readonly retryable: boolean;
  readonly recovery: SyTuiSettingsSurfaceRecovery;
  readonly remedy: string;

  constructor(
    code: SyTuiSettingsSurfaceErrorCode,
    retryable: boolean,
    recovery: SyTuiSettingsSurfaceRecovery,
    remedy: string,
  ) {
    super(`sytui settings: ${code}`);
    this.code = code;
    this.retryable = retryable;
    this.recovery = recovery;
    this.remedy = remedy;
  }
}

/** Application-owned choice between the established and SyTUI-backed paths. */
export interface SyPiSurfaceSwitchOptions {
  readonly useSyTui: boolean;
  readonly legacy: Component;
  readonly settings: SyTuiSettingsSurfaceOptions;
}

/** The bounded scalar-settings surface adopted for the first SyTUI integration. */
export interface SyTuiSettingsSurfaceOptions {
  readonly items: readonly SettingItem[];
  readonly maxVisible: number;
  readonly theme: SettingsListTheme;
  readonly onChange: (
    id: string,
    newValue: string,
    signal: AbortSignal,
  ) => void | SyTuiSettingsSurfaceActionOutcome | Promise<void | SyTuiSettingsSurfaceActionOutcome>;
  readonly onCancel: (
    signal: AbortSignal,
  ) => void | SyTuiSettingsSurfaceActionOutcome | Promise<void | SyTuiSettingsSurfaceActionOutcome>;
  /** Reloads bounded application-owned settings after an uncertain action outcome. */
  readonly reload: (
    signal: AbortSignal,
  ) => SyTuiSettingsSurfaceAuthoritativeState | Promise<SyTuiSettingsSurfaceAuthoritativeState>;
  readonly initialItemId?: string;
  readonly display?: Pick<SettingsListOptions, "groupSpacing" | "showDescription" | "showHint">;
}

/** Bounded application state returned after an action whose prior mutation may be unknown. */
export interface SyTuiSettingsSurfaceAuthoritativeState {
  readonly items: readonly SettingItem[];
  readonly initialItemId?: string;
}

/** An action may replace the optimistic row with an application-authoritative state. */
export interface SyTuiSettingsSurfaceActionOutcome {
  readonly kind: "authoritative";
  readonly state: SyTuiSettingsSurfaceAuthoritativeState;
}

/** Public mount contract for deterministic adapter fault tests and host integration. */
export interface SyTuiSettingsSurfaceMountedApp<State> {
  readonly snapshot: MountedSnapshot<State>;
  refresh(): MountResult<MountedSnapshot<State>>;
  dispose(): unknown;
}

/** Public mount seam; applications may supply a deterministic public JSX mount. */
export interface SyTuiSettingsSurfaceMount {
  <State>(source: AppSource<State>): SyTuiSettingsSurfaceMountedApp<State>;
}

export interface SyTuiSettingsSurfaceDependencies {
  readonly mount?: SyTuiSettingsSurfaceMount;
  /** Injectable action deadline for deterministic hosts and tests. */
  readonly deadline?: SyTuiSettingsSurfaceDeadline;
}

/** Arms one bounded action deadline and returns its idempotent cancellation function. */
export interface SyTuiSettingsSurfaceDeadline {
  arm(onDeadline: () => void): () => void;
}

interface PreparedTheme {
  readonly label: (text: string, selected: boolean) => string;
  readonly value: (text: string, selected: boolean) => string;
  readonly description: (text: string) => string;
  readonly cursor: string;
  readonly hint: (text: string) => string;
  readonly group?: (text: string) => string;
}

interface PreparedOptions {
  readonly items: readonly SurfaceItem[];
  readonly maxVisible: number;
  readonly theme: PreparedTheme;
  readonly onChange: SyTuiSettingsSurfaceOptions["onChange"];
  readonly onCancel: SyTuiSettingsSurfaceOptions["onCancel"];
  readonly reload: SyTuiSettingsSurfaceOptions["reload"];
  readonly selectedIndex: number;
  readonly groupSpacing: number;
  readonly showDescription: boolean;
  readonly showHint: boolean;
}

/**
 * Select the application-owned implementation without reading process state.
 * The legacy component remains the exact rollback object when the switch is off.
 */
export function createSyPiSettingsSurface(options: SyPiSurfaceSwitchOptions): Component {
  return options.useSyTui ? new SyTuiSettingsSurface(options.settings) : options.legacy;
}

/**
 * Public-package adapter for scalar settings. It renders a value-only JSX tree;
 * the surrounding SyPi TUI still owns terminal input, bytes, and restoration.
 */
export class SyTuiSettingsSurface implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  readonly #source: SettingsSurfaceSource;
  readonly #mount: SyTuiSettingsSurfaceMountedApp<SettingsSurfaceState>;
  readonly #deadline: SyTuiSettingsSurfaceDeadline;
  #disposed = false;
  #lastError: SyTuiSettingsSurfaceError | null = null;
  #pendingAction: PendingAction | null = null;
  #transitionActive = false;
  #reloading = false;
  #actionGeneration = 0;
  #reloadGeneration = 0;
  #expiredPendingAction: PendingAction | null = null;
  #emergencyError: SyTuiSettingsSurfaceError | null = null;

  constructor(
    options: SyTuiSettingsSurfaceOptions,
    dependencies: SyTuiSettingsSurfaceDependencies = {},
  ) {
    const prepared = prepareOptions(options);
    const source = new SettingsSurfaceSource(prepared);
    this.#deadline = dependencies.deadline ?? defaultDeadline;
    try {
      this.#transitionActive = true;
      const mountSurface = dependencies.mount ?? mount;
      this.#mount = mountSurface(source);
      this.#source = source;
      source.setThemeFaultReporter(() => this.recordFault("render-failed", true, "preserved"));
    } catch {
      throw surfaceError("mount-failed", false, "disabled");
    } finally {
      this.#transitionActive = false;
    }
  }

  /** Last classified adapter failure; its message is always redacted. */
  get lastError(): SyTuiSettingsSurfaceError | null {
    return this.#lastError;
  }

  render(width: number, context?: RenderContext): string[] {
    const viewportWidth = normalizeWidth(width);
    if (this.#emergencyError !== null) return emergencyRows(this.#emergencyError, viewportWidth);
    if (this.#disposed) return [];
    if (this.#transitionActive) return this.snapshotRows();

    this.#transitionActive = true;
    try {
      const state = this.#source.state;
      if (state.width !== viewportWidth) this.admit({ ...state, width: viewportWidth });
      if (this.#emergencyError !== null) return emergencyRows(this.#emergencyError, viewportWidth);
      if (this.#disposed) return [];

      const current = this.#source.state;
      const routes = surfaceRoutes(current);
      const rows = buildRows(current, () => this.recordFault("render-failed", true, "preserved"));
      for (const [row, entry] of rows.entries()) {
        if (entry.itemIndex === undefined || !canPublishPointer(routes, current, entry.itemIndex))
          continue;
        const itemIndex = entry.itemIndex;
        const itemId = current.items[itemIndex]?.id ?? String(row);
        context?.publish({
          id: `sytui-settings-item-${itemId}`,
          column: 0,
          row,
          width: Math.max(1, viewportWidth),
          height: 1,
          activateOnRelease: true,
          handlePointer: (intent) => this.handlePointerIntent(itemIndex, intent),
        });
      }

      return flattenText(this.#mount.snapshot.element);
    } catch {
      this.recordFault("render-failed", true, "preserved");
      return this.snapshotRows();
    } finally {
      this.#transitionActive = false;
    }
  }

  handleInput(data: string): void {
    this.handleKey(data);
  }

  invalidate(): void {
    this.runTransition(() => this.admit(this.#source.state));
  }

  dispose(): void {
    if (this.#disposed && this.#emergencyError === null) return;
    this.#disposed = true;
    this.cancelPendingAction(false);
    if (!this.disposeMount()) this.#lastError = surfaceError("dispose-failed", false, "disabled");
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleKey(event.data);
    // Pointer reports are resolved by the TUI's rendered-region authority. A
    // raw pointer event has terminal coordinates and cannot safely bypass it.
  }

  private handleKey(data: string): void {
    if (this.#disposed || this.#emergencyError !== null || this.#transitionActive) return;
    const keybindings = getKeybindings();
    if (this.#pendingAction !== null) {
      if (keybindings.matches(data, "tui.select.cancel")) {
        this.runTransition(() => this.cancelPendingAction(true));
      }
      return;
    }
    if (this.#reloading) return;

    this.runTransition(() => {
      const state = this.#source.state;
      const routes = surfaceRoutes(state);
      if (state.error !== null) {
        this.retryAction(data, state, keybindings, routes);
      } else if (routes.move && keybindings.matches(data, "tui.select.up")) {
        this.moveSelection(-1);
      } else if (routes.move && keybindings.matches(data, "tui.select.down")) {
        this.moveSelection(1);
      } else if (routes.page && keybindings.matches(data, "tui.select.pageUp")) {
        this.moveSelection(-this.pageSize(), false);
      } else if (routes.page && keybindings.matches(data, "tui.select.pageDown")) {
        this.moveSelection(this.pageSize(), false);
      } else if (routes.activate && this.isActivationKey(data, keybindings)) {
        this.activateSelection();
      } else if (routes.cancel && keybindings.matches(data, "tui.select.cancel")) {
        this.cancel();
      }
    });
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    if (
      intent.copyMode ||
      this.#disposed ||
      this.#emergencyError !== null ||
      this.#transitionActive
    ) {
      return;
    }
    if (this.#pendingAction !== null) {
      if (intent.kind === "dismiss") this.runTransition(() => this.cancelPendingAction(true));
      return;
    }
    if (this.#reloading) return;

    this.runTransition(() => {
      const state = this.#source.state;
      const routes = surfaceRoutes(state);
      if (state.error !== null) {
        if (routes.activate && intent.kind === "activate" && index === state.selectedIndex) {
          this.activateSelection();
        } else if (routes.cancel && intent.kind === "dismiss") {
          this.cancel();
        }
        return;
      }
      switch (intent.kind) {
        case "hover":
          if (routes.move) this.selectIndex(index);
          return;
        case "activate":
          if (!routes.activate) return;
          this.selectIndex(index);
          this.activateSelection();
          return;
        case "dismiss":
          if (routes.cancel) this.cancel();
          return;
        case "scroll":
          if (routes.move) this.moveSelection(intent.delta, false);
          return;
        case "drag":
          if (routes.move) this.selectIndex(index);
      }
    });
  }

  private moveSelection(delta: number, wrap = true): void {
    const itemCount = this.#source.state.items.length;
    if (itemCount === 0) return;
    const next = this.#source.state.selectedIndex + Math.trunc(delta);
    const selectedIndex = wrap
      ? next < 0
        ? itemCount - 1
        : next >= itemCount
          ? 0
          : next
      : Math.max(0, Math.min(next, itemCount - 1));
    this.selectIndex(selectedIndex);
  }

  private selectIndex(index: number): void {
    const itemCount = this.#source.state.items.length;
    if (itemCount === 0) return;
    const selectedIndex = Math.max(0, Math.min(Math.trunc(index), itemCount - 1));
    if (selectedIndex === this.#source.state.selectedIndex && this.#source.state.error === null)
      return;
    if (
      this.admit({ ...this.#source.state, selectedIndex, error: null, retryAction: null }) ===
      "admitted"
    ) {
      this.#lastError = null;
    }
  }

  private activateSelection(): void {
    const state = this.#source.state;
    const item = state.items[state.selectedIndex];
    if (item === undefined || item.values.length === 0) return;

    const currentIndex = item.values.indexOf(item.currentValue);
    const nextValue = item.values[(currentIndex + 1) % item.values.length];
    if (nextValue === undefined) return;

    const items = state.items.map((candidate, index) =>
      index === state.selectedIndex ? { ...candidate, currentValue: nextValue } : candidate,
    );
    const candidate = { ...state, items, error: null, retryAction: null };
    const pending = this.createPendingAction("activate");
    this.#pendingAction = pending;
    // Admit before application code. The transition lease is already active,
    // so a mount/theme callback cannot re-enter between admission and command.
    if (this.admit(candidate) !== "admitted") {
      this.releasePendingAction(pending);
      return;
    }

    this.invokeAction(pending, () =>
      item.onChange === undefined
        ? this.#source.onChange(item.id, nextValue, pending.controller.signal)
        : item.onChange(nextValue),
    );
  }

  private cancel(): void {
    const pending = this.createPendingAction("cancel");
    this.#pendingAction = pending;
    this.invokeAction(pending, () => this.#source.onCancel(pending.controller.signal));
  }

  private retryAction(
    data: string,
    state: SettingsSurfaceState,
    keybindings: ReturnType<typeof getKeybindings>,
    routes: SettingsListHintRoutes,
  ): void {
    if (routes.activate && this.isActivationKey(data, keybindings)) {
      this.activateSelection();
    } else if (routes.cancel && keybindings.matches(data, "tui.select.cancel")) {
      this.cancel();
    }
  }

  private isActivationKey(data: string, keybindings: ReturnType<typeof getKeybindings>): boolean {
    return keybindings.matches(data, "tui.select.confirm") || data === " ";
  }

  private invokeAction(
    pending: PendingAction,
    invoke: () => SyTuiSettingsSurfaceActionResult,
  ): void {
    try {
      const outcome = invoke();
      if (!isPromiseLike(outcome)) {
        this.completeAction(pending, outcome);
        return;
      }
      this.armDeadline(pending);
      void Promise.resolve(outcome).then(
        (value) =>
          this.runTransition(() => {
            this.completeAction(pending, isActionOutcome(value) ? value : undefined);
          }),
        () => this.runTransition(() => this.reloadAfterUncertainAction(pending)),
      );
    } catch {
      this.reloadAfterUncertainAction(pending);
    }
  }

  private completeAction(
    pending: PendingAction,
    outcome: void | SyTuiSettingsSurfaceActionOutcome,
  ): void {
    if (!this.isCurrentPendingAction(pending)) return;
    let authoritative: SettingsSurfaceState | undefined;
    if (isActionOutcome(outcome)) {
      try {
        authoritative = stateFromAuthoritativeOutcome(outcome, this.#source.state);
      } catch {
        this.reloadAfterUncertainAction(pending);
        return;
      }
    }
    this.releasePendingAction(pending);
    if (this.#disposed || this.#emergencyError !== null) return;
    const state = authoritative ?? this.#source.state;
    if (this.admit({ ...state, error: null, retryAction: null }) === "admitted") {
      this.#lastError = null;
    }
  }

  private armDeadline(pending: PendingAction): void {
    if (!this.isCurrentPendingAction(pending)) return;
    try {
      const cancel = this.#deadline.arm(() => this.expirePendingAction(pending));
      if (typeof cancel !== "function") throw new TypeError("invalid deadline cancel");
      if (this.isCurrentPendingAction(pending)) pending.cancelDeadline = cancel;
      else cancel();
    } catch {
      this.reloadAfterUncertainAction(pending);
    }
  }

  private cancelPendingAction(reload: boolean): void {
    const pending = this.#pendingAction;
    if (pending === null) return;
    if (reload) this.reloadAfterUncertainAction(pending);
    else this.releasePendingAction(pending);
  }

  private expirePendingAction(pending: PendingAction): void {
    if (!this.isCurrentPendingAction(pending)) return;
    if (this.#transitionActive) {
      this.#expiredPendingAction = pending;
      return;
    }
    this.runTransition(() => this.reloadAfterUncertainAction(pending));
  }

  private reloadAfterUncertainAction(pending: PendingAction): void {
    if (!this.isCurrentPendingAction(pending)) return;
    const action = pending.action;
    this.releasePendingAction(pending);
    if (this.#disposed || this.#emergencyError !== null) return;

    this.#reloading = true;
    const generation = this.#reloadGeneration + 1;
    this.#reloadGeneration = generation;
    const controller = new AbortController();
    try {
      const outcome = this.#source.reload(controller.signal);
      if (!isPromiseLike(outcome)) {
        this.completeReload(generation, action, outcome);
        return;
      }
      void Promise.resolve(outcome).then(
        (value) =>
          this.runTransition(() => {
            if (isAuthoritativeState(value)) this.completeReload(generation, action, value);
            else this.failReload(generation);
          }),
        () => this.runTransition(() => this.failReload(generation)),
      );
    } catch {
      this.failReload(generation);
    }
  }

  private completeReload(
    generation: number,
    action: SettingsListHintAction,
    outcome: SyTuiSettingsSurfaceAuthoritativeState,
  ): void {
    if (generation !== this.#reloadGeneration || !this.#reloading) return;
    try {
      const state = stateFromAuthoritativeState(outcome, this.#source.state);
      this.#reloading = false;
      if (this.admit(state) !== "admitted") return;
      this.presentFailure(
        surfaceError(action === "activate" ? "command-failed" : "cancel-failed", true, "reloaded"),
        action,
      );
    } catch {
      this.#reloading = false;
      this.enterEmergency(surfaceError("restore-failed", false, "disabled"));
    }
  }

  private failReload(generation: number): void {
    if (generation !== this.#reloadGeneration || !this.#reloading) return;
    this.#reloading = false;
    this.enterEmergency(surfaceError("restore-failed", false, "disabled"));
  }

  private pageSize(): number {
    const range = visibleRange(this.#source.state);
    return Math.max(1, range.endIndex - range.startIndex);
  }

  /** Admit a complete state while holding the transition lease. */
  private admit(candidate: SettingsSurfaceState): AdmissionResult {
    if (this.#disposed || this.#emergencyError !== null) return "disabled";
    const previous = this.#source.state;
    this.#source.setState(candidate);
    if (this.refreshMatchesSource()) return "admitted";
    this.#source.setState(previous);
    if (this.refreshMatchesSource()) {
      this.#lastError = surfaceError("render-failed", true, "preserved");
      return "restored";
    }
    this.enterEmergency(surfaceError("restore-failed", false, "disabled"));
    return "disabled";
  }

  private refreshMatchesSource(): boolean {
    try {
      const refreshed = this.#mount.refresh();
      return (
        refreshed.ok &&
        refreshed.value.state === this.#source.state &&
        this.#mount.snapshot.state === this.#source.state
      );
    } catch {
      return false;
    }
  }

  private presentFailure(
    error: SyTuiSettingsSurfaceError,
    retryAction: SettingsListHintAction,
  ): void {
    if (this.#disposed || this.#emergencyError !== null) return;
    const state = this.#source.state;
    if (this.admit({ ...state, error: error.code, retryAction }) === "admitted") {
      this.#lastError = error;
    }
  }

  private createPendingAction(action: SettingsListHintAction): PendingAction {
    const generation = this.#actionGeneration + 1;
    this.#actionGeneration = generation;
    return { action, generation, controller: new AbortController(), cancelDeadline: null };
  }

  private isCurrentPendingAction(pending: PendingAction): boolean {
    return this.#pendingAction === pending && pending.generation === this.#actionGeneration;
  }

  private releasePendingAction(pending: PendingAction): void {
    if (!this.isCurrentPendingAction(pending)) return;
    this.#pendingAction = null;
    this.#actionGeneration += 1;
    pending.controller.abort();
    const cancel = pending.cancelDeadline;
    pending.cancelDeadline = null;
    if (cancel !== null) {
      try {
        cancel();
      } catch {
        this.recordFault("render-failed", true, "preserved");
      }
    }
  }

  private runTransition(work: () => void): void {
    if (this.#transitionActive || this.#disposed || this.#emergencyError !== null) return;
    this.#transitionActive = true;
    try {
      work();
    } catch {
      this.recordFault("render-failed", true, "preserved");
    } finally {
      this.#transitionActive = false;
      const expired = this.#expiredPendingAction;
      this.#expiredPendingAction = null;
      if (expired !== null) this.runTransition(() => this.reloadAfterUncertainAction(expired));
    }
  }

  private recordFault(
    code: SyTuiSettingsSurfaceErrorCode,
    retryable: boolean,
    recovery: SyTuiSettingsSurfaceRecovery,
  ): void {
    if (this.#lastError === null && this.#emergencyError === null) {
      this.#lastError = surfaceError(code, retryable, recovery);
    }
  }

  private snapshotRows(): string[] {
    try {
      return flattenText(this.#mount.snapshot.element);
    } catch {
      this.recordFault("render-failed", true, "preserved");
      return [];
    }
  }

  private disposeMount(): boolean {
    try {
      const result = this.#mount.dispose();
      return !isMountFailure(result);
    } catch {
      return false;
    }
  }

  private enterEmergency(error: SyTuiSettingsSurfaceError): void {
    if (this.#emergencyError !== null) return;
    this.#emergencyError = error;
    this.#lastError = error;
    this.#disposed = true;
    this.cancelPendingAction(false);
    this.disposeMount();
  }
}

type SyTuiSettingsSurfaceActionResult =
  | void
  | SyTuiSettingsSurfaceActionOutcome
  | Promise<void | SyTuiSettingsSurfaceActionOutcome>;

interface PendingAction {
  readonly action: SettingsListHintAction;
  readonly generation: number;
  readonly controller: AbortController;
  cancelDeadline: (() => void) | null;
}

type AdmissionResult = "admitted" | "restored" | "disabled";

interface SurfaceItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly currentValue: string;
  readonly values: readonly string[];
  readonly group?: string;
  readonly onChange?: (newValue: string) => void | Promise<void>;
}

interface SettingsSurfaceState {
  readonly items: readonly SurfaceItem[];
  readonly selectedIndex: number;
  readonly width: number;
  readonly error: SyTuiSettingsSurfaceErrorCode | null;
  readonly retryAction: SettingsListHintAction | null;
  readonly theme: PreparedTheme;
  readonly maxVisible: number;
  readonly groupSpacing: number;
  readonly showDescription: boolean;
  readonly showHint: boolean;
}

interface SurfaceRow {
  readonly text: string;
  readonly itemIndex?: number;
}

class SettingsSurfaceSource implements AppSource<SettingsSurfaceState> {
  readonly onChange: SyTuiSettingsSurfaceOptions["onChange"];
  readonly onCancel: SyTuiSettingsSurfaceOptions["onCancel"];
  readonly reload: SyTuiSettingsSurfaceOptions["reload"];
  #disposed = false;
  #state: SettingsSurfaceState;
  #onThemeFault: (() => void) | undefined;
  #hasThemeFault = false;

  constructor(options: PreparedOptions) {
    this.onChange = options.onChange;
    this.onCancel = options.onCancel;
    this.reload = options.reload;
    this.#state = {
      items: options.items,
      selectedIndex: options.selectedIndex,
      width: DEFAULT_VIEWPORT_WIDTH,
      error: null,
      retryAction: null,
      theme: options.theme,
      maxVisible: options.maxVisible,
      groupSpacing: options.groupSpacing,
      showDescription: options.showDescription,
      showHint: options.showHint,
    };
  }

  get state(): SettingsSurfaceState {
    return this.#state;
  }

  getSnapshot(): SettingsSurfaceState {
    return this.#state;
  }

  subscribe(_listener: () => void): () => void {
    return () => undefined;
  }

  setThemeFaultReporter(onThemeFault: () => void): void {
    this.#onThemeFault = onThemeFault;
    if (this.#hasThemeFault) {
      this.#hasThemeFault = false;
      onThemeFault();
    }
  }

  render(state: SettingsSurfaceState): UIElement {
    if (this.#disposed) return createElement("view", { label: "settings" });
    const children = buildRows(state, () => this.reportThemeFault()).map((row) =>
      createElement("text", { selectable: true, text: row.text }),
    );
    return createElement("view", { label: "settings" }, children);
  }

  setState(state: SettingsSurfaceState): void {
    this.#state = state;
  }

  dispose(): void {
    this.#disposed = true;
  }

  private reportThemeFault(): void {
    if (this.#onThemeFault === undefined) this.#hasThemeFault = true;
    else this.#onThemeFault();
  }
}

function prepareOptions(options: SyTuiSettingsSurfaceOptions): PreparedOptions {
  try {
    if (!isRecord(options)) throw surfaceError("invalid-options", false, "preserved");
    if (!Array.isArray(options.items) || options.items.length > MAX_SURFACE_ITEMS) {
      throw surfaceError("invalid-options", false, "preserved");
    }
    if (
      !Number.isSafeInteger(options.maxVisible) ||
      options.maxVisible < 1 ||
      options.maxVisible > MAX_VISIBLE_ITEMS
    ) {
      throw surfaceError("invalid-options", false, "preserved");
    }
    if (typeof options.onChange !== "function" || typeof options.onCancel !== "function") {
      throw surfaceError("invalid-options", false, "preserved");
    }
    if (typeof options.reload !== "function") {
      throw surfaceError("invalid-options", false, "preserved");
    }
    const theme = prepareTheme(options.theme);
    const display = prepareDisplay(options.display);
    const items = prepareItems(options.items);
    const initialItemId =
      options.initialItemId === undefined
        ? undefined
        : boundedText(options.initialItemId, MAX_ITEM_ID_LENGTH);
    const selectedIndex = selectedIndexFor(items, initialItemId);
    return Object.freeze({
      items,
      maxVisible: options.maxVisible,
      theme,
      onChange: options.onChange,
      onCancel: options.onCancel,
      reload: options.reload,
      selectedIndex,
      ...display,
    });
  } catch (cause: unknown) {
    if (cause instanceof SyTuiSettingsSurfaceError) throw cause;
    throw surfaceError("invalid-options", false, "preserved");
  }
}

function prepareTheme(theme: SettingsListTheme): PreparedTheme {
  if (!isRecord(theme)) throw surfaceError("invalid-options", false, "preserved");
  if (
    typeof theme.label !== "function" ||
    typeof theme.value !== "function" ||
    typeof theme.description !== "function" ||
    typeof theme.hint !== "function" ||
    typeof theme.cursor !== "string" ||
    (theme.group !== undefined && typeof theme.group !== "function")
  ) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return Object.freeze({
    label: theme.label,
    value: theme.value,
    description: theme.description,
    hint: theme.hint,
    cursor: themeCursor(theme.cursor),
    ...(theme.group === undefined ? {} : { group: theme.group }),
  });
}

function prepareDisplay(
  display: SyTuiSettingsSurfaceOptions["display"],
): Pick<PreparedOptions, "groupSpacing" | "showDescription" | "showHint"> {
  if (display === undefined) {
    return { groupSpacing: 0, showDescription: true, showHint: true };
  }
  if (!isRecord(display)) throw surfaceError("invalid-options", false, "preserved");
  const groupSpacing = display.groupSpacing ?? 0;
  const showDescription = display.showDescription ?? true;
  const showHint = display.showHint ?? true;
  if (
    !Number.isSafeInteger(groupSpacing) ||
    groupSpacing < 0 ||
    groupSpacing > MAX_GROUP_SPACING ||
    typeof showDescription !== "boolean" ||
    typeof showHint !== "boolean"
  ) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return { groupSpacing, showDescription, showHint };
}

function prepareItem(item: SettingItem): SurfaceItem {
  if (!isRecord(item)) throw surfaceError("invalid-options", false, "preserved");
  if (item.submenu !== undefined) throw surfaceError("invalid-options", false, "preserved");
  if (item.onChange !== undefined && typeof item.onChange !== "function") {
    throw surfaceError("invalid-options", false, "preserved");
  }
  const values = item.values ?? [];
  if (!Array.isArray(values) || values.length > MAX_VALUES_PER_ITEM) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  const preparedValues: string[] = [];
  for (let index = 0; index < values.length; index += 1) {
    if (!(index in values)) throw surfaceError("invalid-options", false, "preserved");
    preparedValues.push(boundedText(values[index], MAX_VALUE_LENGTH));
  }
  return Object.freeze({
    id: boundedText(item.id, MAX_ITEM_ID_LENGTH, true),
    label: boundedText(item.label, MAX_LABEL_LENGTH),
    currentValue: boundedText(item.currentValue, MAX_VALUE_LENGTH),
    values: Object.freeze(preparedValues),
    ...(item.description === undefined
      ? {}
      : { description: boundedText(item.description, MAX_DESCRIPTION_LENGTH) }),
    ...(item.group === undefined ? {} : { group: boundedText(item.group, MAX_GROUP_LENGTH) }),
    ...(item.onChange === undefined ? {} : { onChange: item.onChange }),
  });
}

function prepareItems(items: readonly SettingItem[]): readonly SurfaceItem[] {
  const prepared: SurfaceItem[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < items.length; index += 1) {
    if (!(index in items)) throw surfaceError("invalid-options", false, "preserved");
    const item = prepareItem(items[index]);
    if (ids.has(item.id)) throw surfaceError("invalid-options", false, "preserved");
    ids.add(item.id);
    prepared.push(item);
  }
  return Object.freeze(prepared);
}

function boundedText(value: unknown, limit: number, requireContent = false): string {
  if (typeof value !== "string" || value.length > limit || (requireContent && value.length === 0)) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  if (sanitizeDisplayText(value) !== value)
    throw surfaceError("invalid-options", false, "preserved");
  return value;
}

function themeCursor(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  const sanitized = sanitizeDisplayText(value);
  return hasVisibleFocusMarker(sanitized) ? sanitized : "> ";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function isMountFailure(value: unknown): boolean {
  return isRecord(value) && value.ok === false;
}

function stateFromAuthoritativeOutcome(
  outcome: SyTuiSettingsSurfaceActionOutcome,
  current: SettingsSurfaceState,
): SettingsSurfaceState {
  if (!isRecord(outcome) || outcome.kind !== "authoritative") {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return stateFromAuthoritativeState(outcome.state, current);
}

function stateFromAuthoritativeState(
  outcome: SyTuiSettingsSurfaceAuthoritativeState,
  current: SettingsSurfaceState,
): SettingsSurfaceState {
  if (!isRecord(outcome) || !Array.isArray(outcome.items)) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  const items = prepareItems(outcome.items);
  const initialItemId =
    outcome.initialItemId === undefined
      ? current.items[current.selectedIndex]?.id
      : boundedText(outcome.initialItemId, MAX_ITEM_ID_LENGTH);
  return {
    ...current,
    items,
    selectedIndex: selectedIndexFor(items, initialItemId),
    error: null,
    retryAction: null,
  };
}

function isAuthoritativeState(value: unknown): value is SyTuiSettingsSurfaceAuthoritativeState {
  return isRecord(value) && Array.isArray(value.items);
}

function isActionOutcome(value: unknown): value is SyTuiSettingsSurfaceActionOutcome {
  return isRecord(value) && value.kind === "authoritative" && isAuthoritativeState(value.state);
}

const defaultDeadline: SyTuiSettingsSurfaceDeadline = {
  arm(onDeadline: () => void): () => void {
    const timer = setTimeout(onDeadline, ACTION_DEADLINE_MS);
    return () => clearTimeout(timer);
  },
};

function selectedIndexFor(items: readonly SurfaceItem[], itemId: string | undefined): number {
  if (itemId === undefined) return 0;
  const index = items.findIndex((item) => item.id === itemId);
  return index >= 0 ? index : 0;
}

function normalizeWidth(width: number): number {
  if (!Number.isFinite(width)) return 1;
  return Math.max(1, Math.min(MAX_VIEWPORT_WIDTH, Math.floor(width)));
}

function visibleRange(state: SettingsSurfaceState): { startIndex: number; endIndex: number } {
  const itemCount = state.items.length;
  if (itemCount === 0) return { startIndex: 0, endIndex: 0 };
  const itemWindow = Math.max(1, Math.min(itemCount, state.maxVisible));
  let startIndex = Math.max(
    0,
    Math.min(state.selectedIndex - Math.floor(itemWindow / 2), itemCount - itemWindow),
  );
  let endIndex = Math.min(startIndex + itemWindow, itemCount);
  while (
    renderedRows(state, startIndex, endIndex) > state.maxVisible &&
    endIndex - startIndex > 1
  ) {
    const before = state.selectedIndex - startIndex;
    const after = endIndex - 1 - state.selectedIndex;
    if (after >= before) endIndex -= 1;
    else startIndex += 1;
  }
  return { startIndex, endIndex };
}

function renderedRows(state: SettingsSurfaceState, startIndex: number, endIndex: number): number {
  let rows = endIndex - startIndex;
  for (let index = startIndex; index < endIndex; index += 1) {
    const item = state.items[index];
    const previous = state.items[index - 1];
    if (item?.group !== undefined && (index === startIndex || item.group !== previous?.group)) {
      rows += 1 + (index === startIndex ? 0 : state.groupSpacing);
    }
  }
  if (startIndex > 0 || endIndex < state.items.length) rows += 1;
  return rows;
}

function buildRows(state: SettingsSurfaceState, onThemeFault?: () => void): readonly SurfaceRow[] {
  const rows: SurfaceRow[] = [];
  const width = state.width;
  const routes = surfaceRoutes(state);
  if (state.error !== null) {
    for (const line of failureRows(state)) {
      rows.push({ text: themed(state.theme.hint, line, false, onThemeFault) });
    }
  }

  if (state.items.length === 0) {
    rows.push({ text: themed(state.theme.hint, "  no settings available", false, onThemeFault) });
    if (state.showHint) {
      rows.push({ text: "" });
      for (const hint of hintLinesForState(state, routes)) {
        rows.push({ text: themed(state.theme.hint, hint, false, onThemeFault) });
      }
    }
    return truncateRows(rows, width);
  }

  const range = visibleRange(state);
  const maxLabelWidth = Math.min(
    30,
    Math.max(12, Math.floor(width * 0.48)),
    Math.max(...state.items.map((item) => visibleWidth(item.label))),
  );

  for (let index = range.startIndex; index < range.endIndex; index += 1) {
    const item = state.items[index];
    if (item === undefined) continue;
    const previous = state.items[index - 1];
    if (
      item.group !== undefined &&
      (index === range.startIndex || item.group !== previous?.group)
    ) {
      if (index > range.startIndex && state.groupSpacing > 0) {
        for (let gap = 0; gap < state.groupSpacing; gap += 1) rows.push({ text: "" });
      }
      rows.push({
        text: themed(
          state.theme.group ?? state.theme.hint,
          `  ── ${item.group}`,
          false,
          onThemeFault,
        ),
      });
    }

    const selected = index === state.selectedIndex;
    const indent = item.group === undefined ? "" : "  ";
    const prefix = indent + (selected ? safeCursor(state.theme.cursor) : "  ");
    const label = item.label + " ".repeat(Math.max(0, maxLabelWidth - visibleWidth(item.label)));
    const separator = "  ";
    const usedWidth = visibleWidth(prefix) + maxLabelWidth + visibleWidth(separator);
    const valueWidth = Math.max(1, width - usedWidth - 2);
    const value = truncateToWidth(item.currentValue, valueWidth, "…");
    rows.push({
      itemIndex: index,
      text:
        prefix +
        themed(state.theme.label, label, selected, onThemeFault) +
        separator +
        themed(state.theme.value, value, selected, onThemeFault),
    });
  }

  if (range.startIndex > 0 || range.endIndex < state.items.length) {
    rows.push({
      text: themed(
        state.theme.hint,
        truncateToWidth(`  (${state.selectedIndex + 1}/${state.items.length})`, width - 2, ""),
        false,
        onThemeFault,
      ),
    });
  }

  const selectedItem = state.items[state.selectedIndex];
  if (state.showDescription && selectedItem?.description) {
    rows.push({ text: "" });
    for (const line of wrapTextWithAnsi(selectedItem.description, Math.max(1, width - 4))) {
      rows.push({ text: themed(state.theme.description, `  ${line}`, false, onThemeFault) });
    }
  }
  if (state.showHint) {
    rows.push({ text: "" });
    for (const hint of hintLinesForState(state, routes)) {
      rows.push({ text: themed(state.theme.hint, hint, false, onThemeFault) });
    }
  }
  return truncateRows(rows, width);
}

function failureRows(state: SettingsSurfaceState): readonly string[] {
  const code = formatSurfaceError(state.error ?? "render-failed");
  const failure = `  settings update failed: ${code}`;
  const rows =
    visibleWidth(failure) <= state.width ? [failure] : ["  settings update failed", `  ${code}`];
  return rows;
}

function surfaceRoutes(state: SettingsSurfaceState): SettingsListHintRoutes {
  if (state.error !== null) {
    return {
      move: false,
      page: false,
      activate: state.retryAction === "activate",
      cancel: state.retryAction === "cancel",
      pointerCancel: state.retryAction === "cancel",
    };
  }
  if (state.items.length === 0) {
    return { move: false, page: false, activate: false, cancel: true, pointerCancel: true };
  }
  return { move: true, page: true, activate: true, cancel: true, pointerCancel: true };
}

function hintLinesForState(
  state: SettingsSurfaceState,
  routes: SettingsListHintRoutes,
): readonly string[] {
  if (state.error !== null) {
    if (state.retryAction === "activate" && routes.activate) {
      return settingsRetryHintLines(state.width, "activate");
    }
    if (state.retryAction === "cancel" && routes.cancel) {
      return settingsRetryHintLines(state.width, "cancel");
    }
    return [];
  }
  return settingsListHintLines(state.width, false, routes);
}

function canPublishPointer(
  routes: SettingsListHintRoutes,
  state: SettingsSurfaceState,
  index: number,
): boolean {
  if (state.error === null) return routes.move || routes.activate || routes.cancel;
  if (routes.activate) return index === state.selectedIndex;
  return routes.cancel;
}

function emergencyRows(error: SyTuiSettingsSurfaceError, width: number): string[] {
  const lines = [
    "  settings restore failed",
    `  ${formatSurfaceError(error.code)}`,
    "  create a new settings surface",
  ];
  return lines.map((line) => truncateToWidth(line, width));
}

function truncateRows(rows: readonly SurfaceRow[], width: number): readonly SurfaceRow[] {
  return rows.map((row) => ({
    ...row,
    text: truncateToWidth(sanitizeDisplayText(row.text), width),
  }));
}

function themed(
  decorate: (text: string, selected: boolean) => string,
  text: string,
  selected = false,
  onThemeFault?: () => void,
): string {
  try {
    const result = decorate(text, selected);
    if (typeof result !== "string" || result.length > MAX_THEME_OUTPUT_LENGTH) {
      onThemeFault?.();
      return text;
    }
    return sanitizeDisplayText(result);
  } catch {
    onThemeFault?.();
    return text;
  }
}

function safeCursor(cursor: string): string {
  const sanitized = sanitizeDisplayText(cursor);
  return hasVisibleFocusMarker(sanitized) ? sanitized : "> ";
}

function hasVisibleFocusMarker(value: string): boolean {
  return visibleWidth(value.trim()) > 0;
}

function flattenText(element: UIElement): string[] {
  if (element.kind === "text") {
    const text = element.props.text;
    return typeof text === "string" ? [sanitizeDisplayText(text)] : [];
  }
  return element.children.flatMap(flattenText);
}

function sanitizeDisplayText(value: string): string {
  let result = "";
  for (let index = 0; index < value.length;) {
    const ansi = extractAnsiCode(value, index);
    if (ansi !== null) {
      index += ansi.length;
      continue;
    }
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const character = String.fromCodePoint(codePoint);
    index += character.length;
    if (
      codePoint < 0x20 ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
      codePoint === 0x61c ||
      codePoint === 0x200e ||
      codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
    ) {
      continue;
    }
    result += character;
  }
  return result;
}

function formatSurfaceError(code: SyTuiSettingsSurfaceErrorCode): string {
  return code.slice(0, MAX_SURFACE_ERROR_LENGTH);
}

function surfaceError(
  code: SyTuiSettingsSurfaceErrorCode,
  retryable: boolean,
  recovery: SyTuiSettingsSurfaceRecovery,
): SyTuiSettingsSurfaceError {
  return new SyTuiSettingsSurfaceError(
    code,
    retryable,
    recovery,
    recovery === "disabled"
      ? "create a new settings surface"
      : "retry the requested settings action",
  );
}
