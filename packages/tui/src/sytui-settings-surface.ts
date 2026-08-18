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
  readonly items: readonly SyTuiSettingsSurfaceItem[];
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

/** A SyTUI row receives the owned cancellation signal for an asynchronous change. */
export interface SyTuiSettingsSurfaceItem extends Omit<SettingItem, "onChange"> {
  readonly onChange?: (newValue: string, signal: AbortSignal) => void | Promise<void>;
}

/** Bounded application state returned after an action whose prior mutation may be unknown. */
export interface SyTuiSettingsSurfaceAuthoritativeState {
  readonly items: readonly SyTuiSettingsSurfaceItem[];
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
  dispose(): MountResult<null>;
}

/** Public mount seam; applications may supply a deterministic public JSX mount. */
export interface SyTuiSettingsSurfaceMount {
  <State>(source: AppSource<State>): SyTuiSettingsSurfaceMountedApp<State>;
}

export interface SyTuiSettingsSurfaceDependencies {
  readonly mount?: SyTuiSettingsSurfaceMount;
  /** Injectable action deadline for deterministic hosts and tests. */
  readonly deadline?: SyTuiSettingsSurfaceDeadline;
  /** Ask the owning TUI to paint an asynchronous state transition. */
  readonly requestRender?: () => void;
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
  readonly #requestRender: () => void;
  #disposed = false;
  #disposeRequested = false;
  #mountDisposed = false;
  #lastError: SyTuiSettingsSurfaceError | null = null;
  #pendingAction: PendingAction | null = null;
  #pendingReload: PendingReload | null = null;
  #transitionActive = false;
  #actionGeneration = 0;
  #reloadGeneration = 0;
  #expiredPendingAction: PendingAction | null = null;
  #expiredPendingReload: PendingReload | null = null;
  #emergencyError: SyTuiSettingsSurfaceError | null = null;

  constructor(
    options: SyTuiSettingsSurfaceOptions,
    dependencies: SyTuiSettingsSurfaceDependencies = {},
  ) {
    const prepared = prepareOptions(options);
    const source = new SettingsSurfaceSource(prepared);
    this.#deadline = dependencies.deadline ?? defaultDeadline;
    this.#requestRender =
      typeof dependencies.requestRender === "function"
        ? dependencies.requestRender
        : () => undefined;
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
    if (this.#transitionActive) return this.snapshotRows(viewportWidth);

    this.#transitionActive = true;
    try {
      const state = this.#source.state;
      if (state.width !== viewportWidth) this.admit({ ...state, width: viewportWidth });
      if (this.#emergencyError !== null) return emergencyRows(this.#emergencyError, viewportWidth);
      if (this.#disposed) return [];

      const current = this.#source.state;
      const routes = surfaceRoutes(current);
      const rows = buildRows(current, () => this.recordFault("render-failed", true, "preserved"));
      this.publishSurfaceCancel(context, routes, rows.length, viewportWidth);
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

      return this.snapshotRows(viewportWidth);
    } catch {
      this.recordFault("render-failed", true, "preserved");
      return this.snapshotRows(viewportWidth);
    } finally {
      this.#transitionActive = false;
      this.finishTransition(false);
    }
  }

  handleInput(data: string): void {
    this.handleKey(data);
  }

  invalidate(): void {
    this.runTransition(() => this.admit(this.#source.state));
  }

  dispose(): void {
    this.requestDispose();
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
        this.runTransition(() => this.cancelPendingAction(true, "cancel"));
      }
      return;
    }
    if (this.#pendingReload !== null) return;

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
      if (intent.kind === "dismiss") {
        this.runTransition(() => this.cancelPendingAction(true, "cancel"));
      }
      return;
    }
    if (this.#pendingReload !== null) return;

    this.runTransition(() => {
      const state = this.#source.state;
      const routes = surfaceRoutes(state);
      if (state.error !== null) {
        if (routes.activate && intent.kind === "activate" && index === state.selectedIndex) {
          this.retryActivation(state.retry);
        } else if (routes.cancel && intent.kind === "dismiss") {
          this.retryCancellation(state.retry);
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

  private handleSurfacePointerIntent(intent: PointerIntent): void {
    if (
      intent.copyMode ||
      intent.kind !== "dismiss" ||
      this.#disposed ||
      this.#emergencyError !== null ||
      this.#transitionActive
    ) {
      return;
    }
    if (this.#pendingAction !== null) {
      this.runTransition(() => this.cancelPendingAction(true, "cancel"));
      return;
    }
    if (this.#pendingReload !== null) return;

    this.runTransition(() => {
      const state = this.#source.state;
      if (surfaceRoutes(state).cancel) this.retryCancellation(state.retry);
    });
  }

  private publishSurfaceCancel(
    context: RenderContext | undefined,
    routes: SettingsListHintRoutes,
    rowCount: number,
    width: number,
  ): void {
    if (!routes.pointerCancel) return;
    context?.publish({
      id: "sytui-settings-cancel",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, rowCount),
      handlePointer: (intent) => this.handleSurfacePointerIntent(intent),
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
      this.admit({ ...this.#source.state, selectedIndex, error: null, retry: null }) === "admitted"
    ) {
      this.#lastError = null;
    }
  }

  private activateSelection(): void {
    const state = this.#source.state;
    const item = state.items[state.selectedIndex];
    const targetValue = item === undefined ? undefined : nextValueForItem(item);
    if (item === undefined || targetValue === undefined) return;
    this.startActivation({
      action: "activate",
      itemId: item.id,
      sourceValue: item.currentValue,
      targetValue,
    });
  }

  private retryActivation(retry: RetryIntent | null): void {
    if (retry?.action !== "activate" || !isReplaySafe(retry, this.#source.state)) return;
    this.startActivation(retry);
  }

  private startActivation(retry: ActivateRetryIntent): void {
    const state = this.#source.state;
    const itemIndex = state.items.findIndex((item) => item.id === retry.itemId);
    const item = state.items[itemIndex];
    if (item === undefined || !isReplaySafe(retry, state)) return;

    const items = state.items.map((candidate, index) =>
      index === itemIndex ? { ...candidate, currentValue: retry.targetValue } : candidate,
    );
    const candidate = {
      ...state,
      items,
      selectedIndex: itemIndex,
      phase: "pending" as const,
      error: null,
      retry: null,
    };
    const pending = this.createPendingAction(retry);
    this.#pendingAction = pending;
    if (this.admit(candidate) !== "admitted") {
      this.releasePendingAction(pending);
      return;
    }
    if (this.#disposeRequested || this.#disposed || this.#emergencyError !== null) {
      this.releasePendingAction(pending);
      return;
    }

    this.invokeAction(pending, () =>
      item.onChange === undefined
        ? this.#source.onChange(item.id, retry.targetValue, pending.controller.signal)
        : item.onChange(retry.targetValue, pending.controller.signal),
    );
  }

  private cancel(): void {
    this.startCancel({ action: "cancel" });
  }

  private retryCancellation(retry: RetryIntent | null): void {
    if (retry?.action === "cancel") {
      this.startCancel(retry);
      return;
    }
    this.cancel();
  }

  private startCancel(retry: CancelRetryIntent): void {
    const pending = this.createPendingAction(retry);
    this.#pendingAction = pending;
    const state = this.#source.state;
    if (this.admit({ ...state, phase: "pending", error: null, retry: null }) !== "admitted") {
      this.releasePendingAction(pending);
      return;
    }
    if (this.#disposeRequested || this.#disposed || this.#emergencyError !== null) {
      this.releasePendingAction(pending);
      return;
    }
    this.invokeAction(pending, () => this.#source.onCancel(pending.controller.signal));
  }

  private retryAction(
    data: string,
    state: SettingsSurfaceState,
    keybindings: ReturnType<typeof getKeybindings>,
    routes: SettingsListHintRoutes,
  ): void {
    if (routes.activate && this.isActivationKey(data, keybindings)) {
      this.retryActivation(state.retry);
    } else if (routes.cancel && keybindings.matches(data, "tui.select.cancel")) {
      this.retryCancellation(state.retry);
    }
  }

  private isActivationKey(data: string, keybindings: ReturnType<typeof getKeybindings>): boolean {
    return keybindings.matches(data, "tui.select.confirm") || data === " ";
  }

  private invokeAction(pending: PendingAction, invoke: () => unknown): void {
    try {
      const outcome = invoke();
      if (!isPromiseLike(outcome)) {
        this.completeAction(pending, outcome);
        return;
      }
      this.armActionDeadline(pending);
      void Promise.resolve(outcome).then(
        (value) =>
          this.runTransition(() => {
            this.completeAction(pending, value);
          }),
        () => this.runTransition(() => this.reloadAfterUncertainAction(pending)),
      );
    } catch {
      this.reloadAfterUncertainAction(pending);
    }
  }

  private completeAction(pending: PendingAction, outcome: unknown): void {
    if (!this.isCurrentPendingAction(pending)) return;
    let authoritative: SettingsSurfaceState | undefined;
    if (outcome !== undefined) {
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
    if (this.admit({ ...state, phase: "ready", error: null, retry: null }) === "admitted") {
      this.#lastError = null;
    }
  }

  private armActionDeadline(pending: PendingAction): void {
    if (!this.isCurrentPendingAction(pending)) return;
    try {
      const cancel = this.#deadline.arm(() => this.expirePendingAction(pending));
      if (typeof cancel !== "function") throw new TypeError("invalid deadline cancel");
      if (this.isCurrentPendingAction(pending)) pending.cancelDeadline = cancel;
      else cancel();
    } catch {
      this.releasePendingAction(pending, "dispose");
      this.enterEmergency(surfaceError("restore-failed", false, "disabled"));
    }
  }

  private cancelPendingAction(reload: boolean, reason: AbortReason): void {
    const pending = this.#pendingAction;
    if (pending === null) return;
    if (reload) this.reloadAfterUncertainAction(pending, reason);
    else this.releasePendingAction(pending, reason);
  }

  private expirePendingAction(pending: PendingAction): void {
    if (!this.isCurrentPendingAction(pending)) return;
    if (this.#transitionActive) {
      this.#expiredPendingAction = pending;
      return;
    }
    this.runTransition(() => this.reloadAfterUncertainAction(pending, "deadline"));
  }

  private reloadAfterUncertainAction(pending: PendingAction, reason?: AbortReason): void {
    if (!this.isCurrentPendingAction(pending)) return;
    const retry = pending.retry;
    this.releasePendingAction(pending, reason);
    if (this.#disposed || this.#emergencyError !== null || this.#disposeRequested) return;

    this.startReload(retry);
  }

  private startReload(retry: RetryIntent): void {
    if (this.#pendingReload !== null || this.#disposed || this.#emergencyError !== null) return;
    const pending = this.createPendingReload(retry);
    this.#pendingReload = pending;
    const state = this.#source.state;
    if (this.admit({ ...state, phase: "reloading", error: null, retry: null }) !== "admitted") {
      this.releasePendingReload(pending);
      return;
    }
    if (this.#disposeRequested || this.#disposed || this.#emergencyError !== null) {
      this.releasePendingReload(pending);
      return;
    }
    try {
      const outcome = this.#source.reload(pending.controller.signal);
      if (!isPromiseLike(outcome)) {
        this.completeReload(pending, outcome);
        return;
      }
      this.armReloadDeadline(pending);
      void Promise.resolve(outcome).then(
        (value) => this.runTransition(() => this.completeReload(pending, value)),
        () => this.runTransition(() => this.failReload(pending)),
      );
    } catch {
      this.failReload(pending);
    }
  }

  private completeReload(pending: PendingReload, outcome: unknown): void {
    if (!this.isCurrentPendingReload(pending)) return;
    try {
      const state = stateFromAuthoritativeState(outcome, this.#source.state);
      this.releasePendingReload(pending);
      if (this.#disposed || this.#emergencyError !== null) return;
      if (this.admit({ ...state, phase: "ready", error: null, retry: null }) !== "admitted") return;
      this.presentFailure(
        surfaceError(
          pending.retry.action === "activate" ? "command-failed" : "cancel-failed",
          true,
          "reloaded",
        ),
        pending.retry,
      );
    } catch {
      this.failReload(pending);
    }
  }

  private armReloadDeadline(pending: PendingReload): void {
    if (!this.isCurrentPendingReload(pending)) return;
    try {
      const cancel = this.#deadline.arm(() => this.expirePendingReload(pending));
      if (typeof cancel !== "function") throw new TypeError("invalid deadline cancel");
      if (this.isCurrentPendingReload(pending)) pending.cancelDeadline = cancel;
      else cancel();
    } catch {
      this.failReload(pending, "dispose");
    }
  }

  private expirePendingReload(pending: PendingReload): void {
    if (!this.isCurrentPendingReload(pending)) return;
    if (this.#transitionActive) {
      this.#expiredPendingReload = pending;
      return;
    }
    this.runTransition(() => this.failReload(pending, "deadline"));
  }

  private failReload(pending: PendingReload, reason?: AbortReason): void {
    if (!this.isCurrentPendingReload(pending)) return;
    this.releasePendingReload(pending, reason);
    if (this.#disposed || this.#emergencyError !== null) return;
    this.enterEmergency(surfaceError("restore-failed", false, "disabled"));
  }

  private pageSize(): number {
    const range = visibleRange(this.#source.state);
    return Math.max(1, range.endIndex - range.startIndex);
  }

  /** Admit a complete state while holding the transition lease. */
  private admit(candidate: SettingsSurfaceState): AdmissionResult {
    if (this.#disposed || this.#disposeRequested || this.#emergencyError !== null)
      return "disabled";
    const previous = this.#source.state;
    this.#source.setState(candidate);
    if (this.refreshMatchesSource()) return this.#disposeRequested ? "disabled" : "admitted";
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
      if (isPromiseLike(refreshed)) {
        observeUnexpectedPromise(refreshed);
        return false;
      }
      return (
        isMountSnapshotSuccess(refreshed) &&
        refreshed.value.state === this.#source.state &&
        this.#mount.snapshot.state === this.#source.state
      );
    } catch {
      return false;
    }
  }

  private presentFailure(error: SyTuiSettingsSurfaceError, retry: RetryIntent): void {
    if (this.#disposed || this.#emergencyError !== null) return;
    const state = this.#source.state;
    const safeRetry = retry.action === "activate" && !isReplaySafe(retry, state) ? null : retry;
    if (
      this.admit({ ...state, phase: "ready", error: error.code, retry: safeRetry }) === "admitted"
    ) {
      this.#lastError = error;
    }
  }

  private createPendingAction(retry: RetryIntent): PendingAction {
    const generation = this.#actionGeneration + 1;
    this.#actionGeneration = generation;
    return { retry, generation, controller: new AbortController(), cancelDeadline: null };
  }

  private isCurrentPendingAction(pending: PendingAction): boolean {
    return this.#pendingAction === pending && pending.generation === this.#actionGeneration;
  }

  private releasePendingAction(pending: PendingAction, reason?: AbortReason): void {
    if (!this.isCurrentPendingAction(pending)) return;
    this.#pendingAction = null;
    this.#actionGeneration += 1;
    this.releaseDeadline(pending);
    if (reason !== undefined) abortController(pending.controller, reason);
  }

  private createPendingReload(retry: RetryIntent): PendingReload {
    const generation = this.#reloadGeneration + 1;
    this.#reloadGeneration = generation;
    return { retry, generation, controller: new AbortController(), cancelDeadline: null };
  }

  private isCurrentPendingReload(pending: PendingReload): boolean {
    return this.#pendingReload === pending && pending.generation === this.#reloadGeneration;
  }

  private releasePendingReload(pending: PendingReload, reason?: AbortReason): void {
    if (!this.isCurrentPendingReload(pending)) return;
    this.#pendingReload = null;
    this.#reloadGeneration += 1;
    this.releaseDeadline(pending);
    if (reason !== undefined) abortController(pending.controller, reason);
  }

  private releaseDeadline(pending: DeadlineBound): void {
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
      this.finishTransition(true);
    }
  }

  private finishTransition(requestRender: boolean): void {
    if (this.#disposeRequested) {
      this.drainDispose();
      return;
    }
    const expiredAction = this.#expiredPendingAction;
    this.#expiredPendingAction = null;
    if (expiredAction !== null) {
      this.runTransition(() => this.reloadAfterUncertainAction(expiredAction, "deadline"));
      return;
    }
    const expiredReload = this.#expiredPendingReload;
    this.#expiredPendingReload = null;
    if (expiredReload !== null) {
      this.runTransition(() => this.failReload(expiredReload, "deadline"));
      return;
    }
    if (requestRender) this.requestHostRender();
  }

  private requestDispose(): void {
    if (this.#disposed || this.#disposeRequested) return;
    this.#disposeRequested = true;
    if (!this.#transitionActive) this.drainDispose();
  }

  private drainDispose(): void {
    if (!this.#disposeRequested || this.#transitionActive || this.#disposed) return;
    this.#transitionActive = true;
    try {
      this.#disposed = true;
      this.#disposeRequested = false;
      const pendingAction = this.#pendingAction;
      if (pendingAction !== null) this.releasePendingAction(pendingAction, "dispose");
      const pendingReload = this.#pendingReload;
      if (pendingReload !== null) this.releasePendingReload(pendingReload, "dispose");
      if (!this.disposeMountOnce() && this.#emergencyError === null) {
        this.#lastError = surfaceError("dispose-failed", false, "disabled");
      }
    } finally {
      this.#transitionActive = false;
      this.requestHostRender();
    }
  }

  private requestHostRender(): void {
    try {
      this.#requestRender();
    } catch {
      this.recordFault("render-failed", true, "preserved");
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

  private snapshotRows(width: number): string[] {
    try {
      return flattenText(this.#mount.snapshot.element).map((line) => truncateToWidth(line, width));
    } catch {
      this.recordFault("render-failed", true, "preserved");
      return [];
    }
  }

  private disposeMountOnce(): boolean {
    if (this.#mountDisposed) return true;
    this.#mountDisposed = true;
    try {
      const result = this.#mount.dispose();
      if (isPromiseLike(result)) {
        observeUnexpectedPromise(result);
        return false;
      }
      return isMountNullSuccess(result);
    } catch {
      return false;
    }
  }

  private enterEmergency(error: SyTuiSettingsSurfaceError): void {
    if (this.#emergencyError !== null) return;
    this.#emergencyError = error;
    this.#lastError = error;
    this.requestDispose();
  }
}

interface PendingAction {
  readonly retry: RetryIntent;
  readonly generation: number;
  readonly controller: AbortController;
  cancelDeadline: (() => void) | null;
}

interface PendingReload {
  readonly retry: RetryIntent;
  readonly generation: number;
  readonly controller: AbortController;
  cancelDeadline: (() => void) | null;
}

interface DeadlineBound {
  cancelDeadline: (() => void) | null;
}

type AbortReason = "cancel" | "deadline" | "dispose";

type RetryIntent = ActivateRetryIntent | CancelRetryIntent;

interface ActivateRetryIntent {
  readonly action: "activate";
  readonly itemId: string;
  readonly sourceValue: string;
  readonly targetValue: string;
}

interface CancelRetryIntent {
  readonly action: "cancel";
}

type AdmissionResult = "admitted" | "restored" | "disabled";

interface SurfaceItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly currentValue: string;
  readonly values: readonly string[];
  readonly group?: string;
  readonly onChange?: (newValue: string, signal: AbortSignal) => void | Promise<void>;
}

type SurfacePhase = "ready" | "pending" | "reloading";

interface SettingsSurfaceState {
  readonly items: readonly SurfaceItem[];
  readonly selectedIndex: number;
  readonly width: number;
  readonly phase: SurfacePhase;
  readonly error: SyTuiSettingsSurfaceErrorCode | null;
  readonly retry: RetryIntent | null;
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
      phase: "ready",
      error: null,
      retry: null,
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

function prepareItem(item: SyTuiSettingsSurfaceItem): SurfaceItem {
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

function prepareItems(items: readonly SyTuiSettingsSurfaceItem[]): readonly SurfaceItem[] {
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

function isMountNullSuccess(value: unknown): value is MountResult<null> & { readonly ok: true } {
  return isRecord(value) && value.ok === true && value.value === null;
}

function isMountSnapshotSuccess(
  value: unknown,
): value is MountResult<MountedSnapshot<SettingsSurfaceState>> & { readonly ok: true } {
  return isRecord(value) && value.ok === true && isRecord(value.value) && "state" in value.value;
}

function observeUnexpectedPromise(value: PromiseLike<unknown>): void {
  try {
    void Promise.resolve(value).then(
      () => undefined,
      () => undefined,
    );
  } catch {
    // A malformed thenable has no externally observable result to preserve.
  }
}

function abortController(controller: AbortController, reason: AbortReason): void {
  if (!controller.signal.aborted) controller.abort(reason);
}

function stateFromAuthoritativeOutcome(
  outcome: unknown,
  current: SettingsSurfaceState,
): SettingsSurfaceState {
  if (!isRecord(outcome) || outcome.kind !== "authoritative") {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return stateFromAuthoritativeState(outcome.state, current);
}

function stateFromAuthoritativeState(
  outcome: unknown,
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
    retry: null,
  };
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

function nextValueForItem(item: SurfaceItem): string | undefined {
  if (item.values.length === 0) return undefined;
  const currentIndex = item.values.indexOf(item.currentValue);
  const target = item.values[(currentIndex + 1) % item.values.length];
  return target === item.currentValue ? undefined : target;
}

function isReplaySafe(retry: ActivateRetryIntent, state: SettingsSurfaceState): boolean {
  const item = state.items.find((candidate) => candidate.id === retry.itemId);
  return (
    item !== undefined &&
    item.currentValue === retry.sourceValue &&
    item.values.includes(retry.targetValue) &&
    retry.targetValue !== retry.sourceValue
  );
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
  if (state.phase === "pending") {
    rows.push({ text: themed(state.theme.hint, "  updating settings", false, onThemeFault) });
  } else if (state.phase === "reloading") {
    rows.push({ text: themed(state.theme.hint, "  reloading settings", false, onThemeFault) });
  }
  if (state.error !== null) {
    for (const line of failureRows(state)) {
      rows.push({ text: themed(state.theme.hint, line, false, onThemeFault) });
    }
  }

  if (state.items.length === 0) {
    rows.push({ text: themed(state.theme.hint, "  no settings available", false, onThemeFault) });
    const hints = hintLinesForState(state, routes);
    if (state.showHint && hints.length > 0) {
      rows.push({ text: "" });
      for (const hint of hints) {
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
    const hints = hintLinesForState(state, routes);
    if (hints.length > 0) rows.push({ text: "" });
    for (const hint of hints) {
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
  if (state.phase === "pending") {
    return { move: false, page: false, activate: false, cancel: true, pointerCancel: true };
  }
  if (state.phase === "reloading") {
    return { move: false, page: false, activate: false, cancel: false, pointerCancel: false };
  }
  if (state.error !== null) {
    return {
      move: false,
      page: false,
      activate: state.retry?.action === "activate" && isReplaySafe(state.retry, state),
      cancel: true,
      pointerCancel: true,
    };
  }
  if (state.items.length === 0) {
    return { move: false, page: false, activate: false, cancel: true, pointerCancel: true };
  }
  const move = state.items.length > 1;
  const range = visibleRange(state);
  const page = move && (range.startIndex > 0 || range.endIndex < state.items.length);
  const selected = state.items[state.selectedIndex];
  return {
    move,
    page,
    activate: selected !== undefined && nextValueForItem(selected) !== undefined,
    cancel: true,
    pointerCancel: true,
  };
}

function hintLinesForState(
  state: SettingsSurfaceState,
  routes: SettingsListHintRoutes,
): readonly string[] {
  if (state.error !== null) {
    if (state.retry?.action === "activate" && routes.activate) {
      return settingsRetryHintLines(state.width, "activate", routes.cancel);
    }
    if (state.retry?.action === "cancel" && routes.cancel) {
      return settingsRetryHintLines(state.width, "cancel");
    }
  }
  return settingsListHintLines(state.width, false, routes);
}

function canPublishPointer(
  routes: SettingsListHintRoutes,
  state: SettingsSurfaceState,
  index: number,
): boolean {
  if (state.phase !== "ready") return false;
  if (state.error === null) return routes.move || routes.activate;
  return routes.activate && index === state.selectedIndex;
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
