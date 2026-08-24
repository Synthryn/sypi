import {
  CompositeKeyRouter,
  KeyboardRouter,
  PointerRouter,
  type CommandRegistry,
  type CommandInvocation,
  type CompositeKeyRouterOptions,
  type EventDispatcher,
  type FocusManager,
  type HitTester,
  type InteractionError,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerEventMetadata,
  type PointerOutcome,
} from "@sytui/core";
import type {
  InputFocusEvent,
  InputKeyEvent,
  InputMouseEvent,
  InputParserEvent,
  InputPasteEvent,
  InputResizeEvent,
  InputSignalEvent,
  InputTextEvent,
} from "./index.ts";
import {
  artifactError,
  createArtifactPreparation,
  freezeArtifactSnapshot,
  isCompleteArtifactSnapshot,
  rootScopeIdFor,
  validateArtifactSnapshot,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import {
  invokeInputAsync,
  invokeInputSync,
  type InputInteractionCallbackContext,
  type InputInteractionAsyncHandler,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";
import {
  InputInteractionPublicationLeaseManager,
  type InputInteractionPublicationLease,
} from "./interaction-lease.ts";
import { isPointerTargetAllowed } from "./interaction-pointer-authorization.ts";
import {
  applyArtifactRegistries,
  failClosed,
  type InputInteractionRegistries,
} from "./interaction-publication.ts";
import { type ActivePointerState } from "./interaction-pointer-state.ts";
import {
  dispatchMouseEvent,
  dispatchMouseEventAsync,
  dispatchPointerCancellation,
  dispatchPointerCancellationAsync,
  type MouseDispatchOptions,
} from "./interaction-mouse.ts";
import {
  dispatchPaste as dispatchPasteInput,
  dispatchPasteAsync as dispatchPasteInputAsync,
  pasteReceipt,
} from "./interaction-keyboard.ts";
import { createInteractionReceipt, failure, success } from "./interaction-dispatch-support.ts";
import {
  dispatchInteractionFocus,
  dispatchInteractionFocusAsync,
  dispatchInteractionKey,
  dispatchInteractionKeyAsync,
  dispatchInteractionResize,
  dispatchInteractionSignal,
  dispatchInteractionSignalAsync,
  dispatchInteractionText,
  dispatchInteractionTextAsync,
  cancelInteractionComposition,
  cancelInteractionCompositionAsync,
  synchronizeInteractionRoute,
  synchronizeInteractionRouteAsync,
  type LifecycleContext,
} from "./interaction-lifecycle.ts";
import {
  authorizedWheel,
  createWheelBurst,
  dispatchWheelBurst,
  dispatchWheelBurstAsync,
  pointerTargetEnabled,
  type WheelAuthorization,
} from "./interaction-wheel.ts";
export type {
  InputInteractionArtifactLimits,
  InputInteractionArtifactPreparation,
  InputInteractionArtifactSnapshot,
  InputInteractionArtifacts,
  InputInteractionParent,
} from "./interaction-artifacts.ts";
export type { InputInteractionPublicationLease } from "./interaction-lease.ts";
const POINTER_ID = 0;

const SYNCHRONOUS_DISPATCH_BUSY_ERROR: InteractionError = Object.freeze({
  code: "interaction-event-failed",
  operation: "interaction.dispatch",
  expected: Object.freeze(["no asynchronous interaction dispatch in progress"]),
  received: Object.freeze(["an asynchronous interaction dispatch is in progress"]),
  remedy: "await pending asynchronous interaction dispatches before dispatching synchronously",
  severity: "error",
  redacted: true,
});

export type InputInteractionRoute =
  | "focus"
  | "ignored"
  | "keyboard"
  | "paste"
  | "pointer"
  | "resize"
  | "text";
export interface InputInteractionViewport {
  readonly columns: number;
  readonly rows: number;
}
export interface InputInteractionHostSnapshot {
  /** The focus manager's committed target after the latest dispatched input. */
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

export type InputInteractionHandlerResult = boolean | void;

export type InputInteractionKeyHandler = (event: InputKeyEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncKeyHandler = InputInteractionAsyncHandler<InputKeyEvent>;

export type InputInteractionTextHandler = (event: InputTextEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncTextHandler = InputInteractionAsyncHandler<InputTextEvent>;

export type InputInteractionCompositionHandler = (
  event: InputTextEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncCompositionHandler = InputInteractionAsyncHandler<InputTextEvent>;

export type InputInteractionSignalHandler = (event: InputSignalEvent) => void;
export type InputInteractionAsyncSignalHandler = InputInteractionAsyncHandler<
  InputSignalEvent,
  void
>;

export type InputInteractionMouseHandler = (
  event: InputMouseEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncMouseHandler = InputInteractionAsyncHandler<InputMouseEvent>;

export type InputInteractionPasteHandler = (
  event: InputPasteEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncPasteHandler = InputInteractionAsyncHandler<InputPasteEvent>;

export interface InputInteractionHostOptions {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly onCommand?: (invocation: CommandInvocation) => undefined;
  readonly onCommandAsync?: (
    invocation: CommandInvocation,
    context?: InputInteractionCallbackContext,
  ) => void | Promise<void>;
  readonly onKey?: InputInteractionKeyHandler;
  readonly onKeyAsync?: InputInteractionAsyncKeyHandler;
  /** Fallback mouse handler used when no semantic pointer command matches. */
  readonly onMouse?: InputInteractionMouseHandler;
  readonly onMouseAsync?: InputInteractionAsyncMouseHandler;
  readonly onPaste?: InputInteractionPasteHandler;
  readonly onPasteAsync?: InputInteractionAsyncPasteHandler;
  readonly onResize?: (event: InputResizeEvent) => void;
  readonly onComposition?: InputInteractionCompositionHandler;
  readonly onCompositionAsync?: InputInteractionAsyncCompositionHandler;
  readonly onFocus?: (event: InputFocusEvent) => void;
  readonly onFocusAsync?: (
    event: InputFocusEvent,
    context?: InputInteractionCallbackContext,
  ) => void | Promise<void>;
  readonly onSignal?: (event: InputSignalEvent) => void;
  readonly onSignalAsync?: InputInteractionAsyncSignalHandler;
  readonly onText?: InputInteractionTextHandler;
  readonly onTextAsync?: InputInteractionAsyncTextHandler;
  /** Optional lifecycle bridge for callback cancellation and teardown joins. */
  readonly lifecycle?: InputInteractionLifecycle;
  readonly compositeKeyRouterOptions?: Pick<CompositeKeyRouterOptions, "now" | "timeoutMs">;
}

export interface InputInteractionReceipt {
  readonly command: CommandInvocation | null;
  readonly event: InputParserEvent;
  readonly handled: boolean;
  readonly keyboard: KeyboardOutcome | null;
  readonly pointer: PointerOutcome | null;
  readonly route: InputInteractionRoute;
  readonly targetId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

export type InputInteractionCommandHandler = (invocation: CommandInvocation) => undefined;

export type InputInteractionAsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: InputInteractionCallbackContext,
) => void | Promise<void>;

export class InputInteractionHost {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;
  readonly #focus: FocusManager;
  readonly #hitTester: HitTester;
  readonly #keyboard: KeyboardRouter;
  readonly #onCommand: InputInteractionCommandHandler | undefined;
  readonly #onCommandAsync: InputInteractionAsyncCommandHandler | undefined;
  readonly #onKey: InputInteractionKeyHandler | undefined;
  readonly #onKeyAsync: InputInteractionAsyncKeyHandler | undefined;
  readonly #onMouse: InputInteractionMouseHandler | undefined;
  readonly #onMouseAsync: InputInteractionAsyncMouseHandler | undefined;
  readonly #onPaste: InputInteractionPasteHandler | undefined;
  readonly #onPasteAsync: InputInteractionAsyncPasteHandler | undefined;
  readonly #onResize: ((event: InputResizeEvent) => void) | undefined;
  readonly #onComposition: InputInteractionCompositionHandler | undefined;
  readonly #onCompositionAsync: InputInteractionAsyncCompositionHandler | undefined;
  readonly #onFocus: ((event: InputFocusEvent) => void) | undefined;
  readonly #onFocusAsync: ((event: InputFocusEvent) => void | Promise<void>) | undefined;
  readonly #onSignal: ((event: InputSignalEvent) => void) | undefined;
  readonly #onSignalAsync: ((event: InputSignalEvent) => void | Promise<void>) | undefined;
  readonly #onText: InputInteractionTextHandler | undefined;
  readonly #onTextAsync: InputInteractionAsyncTextHandler | undefined;
  readonly #lifecycle: InputInteractionLifecycle | undefined;
  readonly #pointer: PointerRouter;
  readonly #artifactLimits: InputInteractionArtifactLimits;
  #artifactSnapshot: InputInteractionArtifactSnapshot | null = null;
  #artifactGeneration = 0;
  readonly #publicationLeases = new InputInteractionPublicationLeaseManager();
  readonly #preparations = new WeakSet<InputInteractionArtifactPreparation>();
  #terminalFocused = true;
  #viewport: InputInteractionViewport | null = null;
  #routeGeneration: string | null = null;
  #activePointer: ActivePointerState | null = null;
  #compositionActive = false;
  #lastPointerMetadata: PointerEventMetadata | null = null;
  #pendingPointerCancellation: Promise<InteractionResult<PointerOutcome>> | null = null;
  /**
   * Async handlers can yield while they still own host state. Queue complete
   * dispatches so a later route, focus, composition, or pointer event cannot
   * commit through that await and invalidate the earlier receipt.
   */
  #asyncDispatchTail: Promise<void> | null = null;
  #asyncDispatchPending = 0;
  #syncDispatchActive = false;
  readonly #receipt = createInteractionReceipt(() => ({
    terminalFocused: this.#terminalFocused,
    viewport: this.#viewport,
  }));

  get #registries(): InputInteractionRegistries {
    return {
      commands: this.#commands,
      dispatcher: this.#dispatcher,
      focus: this.#focus,
      hitTester: this.#hitTester,
    };
  }

  private lifecycleContext(): LifecycleContext {
    return {
      keyboard: this.#keyboard,
      focus: this.#focus,
      artifactSnapshot: this.#artifactSnapshot,
      onCommand: this.#onCommand,
      onCommandAsync: this.#onCommandAsync,
      onKey: this.#onKey,
      onKeyAsync: this.#onKeyAsync,
      onComposition: this.#onComposition,
      onCompositionAsync: this.#onCompositionAsync,
      onFocus: this.#onFocus,
      onFocusAsync: this.#onFocusAsync,
      onSignal: this.#onSignal,
      onSignalAsync: this.#onSignalAsync,
      onResize: this.#onResize,
      onText: this.#onText,
      onTextAsync: this.#onTextAsync,
      lifecycle: this.#lifecycle,
      cancelPointer: () => this.cancelPointer(),
      cancelPointerAsync: () => this.cancelPointerAsync(),
      dispatchKey: (event) => this.dispatchKey(event),
      dispatchKeyAsync: (event) => this.dispatchKeyAsync(event),
      receipt: this.#receipt,
      setTerminalFocused: (focused) => {
        this.#terminalFocused = focused;
      },
      setViewport: (viewport) => {
        this.#viewport = viewport;
      },
      compositionActive: this.#compositionActive,
      setCompositionActive: (active) => {
        this.#compositionActive = active;
      },
      routeGeneration: this.#routeGeneration,
      setRouteGeneration: (generation) => {
        this.#routeGeneration = generation;
      },
    };
  }

  constructor(options: InputInteractionHostOptions) {
    this.#commands = options.commands;
    this.#dispatcher = options.dispatcher;
    this.#focus = options.focus;
    this.#hitTester = options.hitTester;
    this.#keyboard = new KeyboardRouter(
      options.commands,
      options.dispatcher,
      new CompositeKeyRouter({ allowOverlapping: true, ...options.compositeKeyRouterOptions }),
    );
    this.#onCommand = options.onCommand;
    this.#onCommandAsync = options.onCommandAsync;
    this.#onKey = options.onKey;
    this.#onKeyAsync = options.onKeyAsync;
    this.#onMouse = options.onMouse;
    this.#onMouseAsync = options.onMouseAsync;
    this.#onPaste = options.onPaste;
    this.#onPasteAsync = options.onPasteAsync;
    this.#onResize = options.onResize;
    this.#onComposition = options.onComposition;
    this.#onCompositionAsync = options.onCompositionAsync;
    this.#onFocus = options.onFocus;
    this.#onFocusAsync = options.onFocusAsync;
    this.#onSignal = options.onSignal;
    this.#onSignalAsync = options.onSignalAsync;
    this.#onText = options.onText;
    this.#onTextAsync = options.onTextAsync;
    this.#lifecycle = options.lifecycle;
    this.#pointer = new PointerRouter(options.hitTester, options.dispatcher, {
      isTargetAllowed: (targetId, ownerId) => this.pointerTargetAllowed(targetId, ownerId),
    });
    this.#artifactLimits = Object.freeze({
      maxBindings: options.commands.limits.maxBindings,
      maxCommands: options.commands.limits.maxCommands,
      maxRegions: options.hitTester.limits.maxRegions,
      maxScopes: options.focus.limits.maxScopes,
      maxTargets: options.dispatcher.limits.maxTargets,
      rootScopeId: options.focus.limits.rootScopeId,
    });
  }

  get snapshot(): InputInteractionHostSnapshot {
    return Object.freeze({
      focusedNodeId: this.#focus.state.focusedNodeId,
      terminalFocused: this.#terminalFocused,
      viewport: this.#viewport,
    });
  }

  /** The last complete renderer publication accepted by this host. */
  get artifacts(): InputInteractionArtifactSnapshot | null {
    return this.#artifactSnapshot;
  }

  acquirePublicationLease(): InteractionResult<InputInteractionPublicationLease> {
    return this.#publicationLeases.acquire();
  }

  releasePublicationLease(lease: InputInteractionPublicationLease): InteractionResult<boolean> {
    return this.#publicationLeases.release(lease);
  }

  /** Validate and stage a complete artifact publication for the rendered frame. */
  prepareArtifacts(
    artifacts: InputInteractionArtifactSnapshot,
    lease?: InputInteractionPublicationLease,
  ): InteractionResult<InputInteractionArtifactPreparation> {
    const leaseCheck = this.#publicationLeases.check(lease?.token, "prepare");
    if (!leaseCheck.ok) return leaseCheck;
    let frozen: InputInteractionArtifactSnapshot;
    try {
      frozen = freezeArtifactSnapshot(artifacts);
    } catch (cause: unknown) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.validate",
          ["a complete interaction artifact snapshot"],
          [cause instanceof Error ? "invalid artifact value" : "unknown artifact value"],
          "derive a complete artifact snapshot from one committed scene",
        ),
      );
    }
    const validated = validateArtifactSnapshot(frozen, this.#artifactLimits);
    if (!validated.ok) return validated;
    const preparation = createArtifactPreparation(frozen, this.#artifactGeneration, lease?.token);
    this.#preparations.add(preparation);
    return success(preparation);
  }

  /**
   * Publish a preparation synchronously. Core registries validate and replace
   * their own candidates atomically; this boundary applies them without an
   * observable async gap and restores the previous publication if a registry
   * unexpectedly rejects after preparation.
   */
  commitArtifacts(preparation: InputInteractionArtifactPreparation): InteractionResult<boolean> {
    const leaseCheck = this.#publicationLeases.check(preparation.leaseToken, "commit");
    if (!leaseCheck.ok) return leaseCheck;
    if (
      !this.#preparations.has(preparation) ||
      preparation.generation !== this.#artifactGeneration
    ) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.commit",
          ["a current validated artifact preparation"],
          ["stale or unknown preparation"],
          "prepare the complete artifact snapshot again before committing",
        ),
      );
    }
    const previous = this.#artifactSnapshot;
    const applied = applyArtifactRegistries(this.#registries, preparation.artifacts);
    if (!applied.ok) {
      const restored =
        previous === null
          ? failClosed(this.#registries, rootScopeIdFor(preparation.artifacts.focusScopes))
          : applyArtifactRegistries(this.#registries, previous);
      if (!restored.ok) {
        this.#artifactSnapshot = null;
        this.#artifactGeneration += 1;
        return failure(
          artifactError(
            "interaction-target-invalid",
            "interaction.artifacts.rollback",
            ["a restorable interaction publication"],
            ["registry rollback failed"],
            "recreate the interaction host after a failed publication",
          ),
        );
      }
      return applied;
    }
    this.#artifactSnapshot = preparation.artifacts;
    this.#artifactGeneration += 1;
    return success(true);
  }

  private authorizeWheel(event: InputMouseEvent): WheelAuthorization | null {
    const hit = this.#hitTester.hitTest(event.column, event.row);
    if (!hit.ok || hit.value === null) return null;
    return authorizedWheel(
      hit.value.targetId,
      hit.value.ownerId,
      this.pointerTargetAllowed(hit.value.targetId, hit.value.ownerId),
      (nodeId) => pointerTargetEnabled(this.#dispatcher.getTarget(nodeId)),
    );
  }

  private pointerTargetAllowed(targetId: bigint, ownerId: bigint): boolean {
    const scopes = this.#artifactSnapshot ?? undefined;
    return isPointerTargetAllowed(this.#focus, this.#dispatcher, targetId, ownerId, scopes);
  }

  dispatch(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
    if (!this.beginSynchronousDispatch()) return failure(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
    try {
      return this.dispatchUnlocked(event);
    } finally {
      this.endSynchronousDispatch();
    }
  }

  private dispatchUnlocked(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
    const route = this.synchronizeRoute(event.routeGeneration);
    if (!route.ok) return failure(route.error);
    switch (event.type) {
      case "key":
        return this.dispatchKey(event);
      case "mouse":
        return this.dispatchMouse(event);
      case "focus":
        return this.dispatchFocus(event);
      case "resize":
        return this.dispatchResize(event);
      case "text":
        return this.dispatchText(event);
      case "paste":
        return this.dispatchPaste(event);
      case "control":
      case "eof":
      case "error":
      case "reply":
        return this.#receipt(event, "ignored", false, null, null, null);
      case "signal":
        if (event.signal === "suspend") {
          const cancelled = this.cancelPointer();
          if (!cancelled.ok) return failure(cancelled.error);
        }
        return this.dispatchSignal(event);
    }
  }

  async dispatchAsync(
    event: InputParserEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return this.enqueueAsyncDispatch(() => this.dispatchAsyncUnlocked(event));
  }

  private async enqueueAsyncDispatch<Value>(operation: () => Promise<Value>): Promise<Value> {
    const previous = this.#asyncDispatchTail;
    let release: (() => void) | undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#asyncDispatchTail = current;
    this.#asyncDispatchPending += 1;
    if (previous !== null) await previous;
    try {
      return await operation();
    } finally {
      this.#asyncDispatchPending -= 1;
      release?.();
      if (this.#asyncDispatchTail === current) this.#asyncDispatchTail = null;
    }
  }

  private async dispatchAsyncUnlocked(
    event: InputParserEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    if (event.type === "mouse" && this.#pendingPointerCancellation !== null) {
      const cancellation = await this.#pendingPointerCancellation;
      if (!cancellation.ok) return failure(cancellation.error);
    }
    const route = await this.synchronizeRouteAsync(event.routeGeneration);
    if (!route.ok) return failure(route.error);
    switch (event.type) {
      case "key":
        return this.dispatchKeyAsync(event);
      case "mouse":
        return this.dispatchMouseAsync(event);
      case "focus":
        return this.dispatchFocusAsync(event);
      case "resize":
        return this.dispatchResize(event);
      case "text":
        return this.dispatchTextAsync(event);
      case "paste":
        return this.dispatchPasteAsync(event);
      case "control":
      case "eof":
      case "error":
      case "reply":
        return this.#receipt(event, "ignored", false, null, null, null);
      case "signal":
        if (event.signal === "suspend") {
          const cancelled = await this.cancelPointerAsync();
          if (!cancelled.ok) return failure(cancelled.error);
        }
        return this.dispatchSignalAsync(event);
    }
  }

  dispatchBatch(
    events: readonly InputParserEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    if (!this.beginSynchronousDispatch()) {
      const rejected = failure<InputInteractionReceipt>(SYNCHRONOUS_DISPATCH_BUSY_ERROR);
      return Object.freeze(events.map(() => rejected));
    }
    try {
      return this.dispatchBatchUnlocked(events);
    } finally {
      this.endSynchronousDispatch();
    }
  }

  private dispatchBatchUnlocked(
    events: readonly InputParserEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    const results: InteractionResult<InputInteractionReceipt>[] = [];
    let index = 0;
    while (index < events.length) {
      const burst = createWheelBurst(events, index, (event) => this.authorizeWheel(event));
      if (burst === null) {
        const event = events[index];
        if (event === undefined) break;
        results.push(this.dispatchUnlocked(event));
        index += 1;
        continue;
      }
      results.push(
        ...dispatchWheelBurst(
          burst,
          (event, delta, deltaColumn) => this.dispatchMouse(event, delta, deltaColumn),
          (event, value) => this.repeatWheelReceipt(event, value),
        ),
      );
      index += burst.events.length;
    }
    return Object.freeze(results);
  }

  async dispatchBatchAsync(
    events: readonly InputParserEvent[],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    return this.enqueueAsyncDispatch(() => this.dispatchBatchAsyncUnlocked(events));
  }

  private async dispatchBatchAsyncUnlocked(
    events: readonly InputParserEvent[],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    const results: InteractionResult<InputInteractionReceipt>[] = [];
    let index = 0;
    while (index < events.length) {
      const burst = createWheelBurst(events, index, (event) => this.authorizeWheel(event));
      if (burst === null) {
        const event = events[index];
        if (event === undefined) break;
        results.push(await this.dispatchAsyncUnlocked(event));
        index += 1;
        continue;
      }
      results.push(
        ...(await dispatchWheelBurstAsync(
          burst,
          (event, delta, deltaColumn) => this.dispatchMouseAsync(event, delta, deltaColumn),
          (event, value) => this.repeatWheelReceiptAsync(event, value),
        )),
      );
      index += burst.events.length;
    }
    return Object.freeze(results);
  }

  private beginSynchronousDispatch(): boolean {
    if (this.#syncDispatchActive || this.#asyncDispatchPending > 0) return false;
    this.#syncDispatchActive = true;
    return true;
  }

  private endSynchronousDispatch(): void {
    this.#syncDispatchActive = false;
  }

  capturePointer(targetId: bigint): InteractionResult<boolean> {
    return this.#pointer.capture(POINTER_ID, targetId);
  }

  releasePointerCapture(): InteractionResult<boolean> {
    return this.#pointer.releaseCapture(POINTER_ID);
  }

  cancelPointer(): InteractionResult<PointerOutcome> {
    return dispatchPointerCancellation(this.mouseDispatchOptions(), this.#lastPointerMetadata);
  }

  async cancelPointerAsync(): Promise<InteractionResult<PointerOutcome>> {
    if (this.#pendingPointerCancellation !== null) {
      return dispatchPointerCancellationAsync(
        this.mouseDispatchOptions(),
        this.#lastPointerMetadata,
      );
    }
    const operation = dispatchPointerCancellationAsync(
      this.mouseDispatchOptions(),
      this.#lastPointerMetadata,
    );
    this.#pendingPointerCancellation = operation;
    return operation.finally(() => (this.#pendingPointerCancellation = null));
  }

  private synchronizeRoute(routeGeneration: string): InteractionResult<boolean> {
    return synchronizeInteractionRoute(this.lifecycleContext(), routeGeneration);
  }

  private synchronizeRouteAsync(routeGeneration: string): Promise<InteractionResult<boolean>> {
    return synchronizeInteractionRouteAsync(this.lifecycleContext(), routeGeneration);
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    if (this.#publicationLeases.active) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.replace",
          ["no active renderer publication lease"],
          ["renderer publication is in progress"],
          "wait for the active renderer publication to finish before replacing artifacts",
        ),
      );
    }
    if (isCompleteArtifactSnapshot(artifacts)) {
      const preparation = this.prepareArtifacts(artifacts);
      if (!preparation.ok) return preparation;
      return this.commitArtifacts(preparation.value);
    }
    // Partial updates are retained for low-level callers that only own a hit
    // map. Complete renderer publications must use prepare/commit above.
    const replaced = this.#hitTester.replace(artifacts.hitRegions);
    if (!replaced.ok) return replaced;
    if (this.#artifactSnapshot !== null) {
      this.#artifactSnapshot = freezeArtifactSnapshot({
        ...this.#artifactSnapshot,
        hitRegions: artifacts.hitRegions,
      });
    }
    this.#artifactGeneration += 1;
    return replaced;
  }

  private dispatchKey(event: InputKeyEvent): InteractionResult<InputInteractionReceipt> {
    return dispatchInteractionKey(this.lifecycleContext(), event);
  }

  private dispatchKeyAsync(
    event: InputKeyEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionKeyAsync(this.lifecycleContext(), event);
  }

  private dispatchMouse(
    event: InputMouseEvent,
    wheelDelta: number = event.delta,
    wheelDeltaColumn: number = event.deltaColumn ?? 0,
  ): InteractionResult<InputInteractionReceipt> {
    return dispatchMouseEvent(this.mouseDispatchOptions(), event, wheelDelta, wheelDeltaColumn);
  }

  private async dispatchMouseAsync(
    event: InputMouseEvent,
    wheelDelta: number = event.delta,
    wheelDeltaColumn: number = event.deltaColumn ?? 0,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchMouseEventAsync(
      this.mouseDispatchOptions(),
      event,
      wheelDelta,
      wheelDeltaColumn,
    );
  }

  private repeatWheelReceipt(
    event: InputMouseEvent,
    first: InputInteractionReceipt,
  ): InteractionResult<InputInteractionReceipt> {
    if (first.command !== null) {
      return this.#receipt(event, "pointer", first.handled, first.targetId, null, null);
    }
    const fallback = invokeInputSync(
      "mouse",
      this.#onMouse,
      event,
      this.#onMouseAsync !== undefined,
    );
    if (!fallback.ok) return failure(fallback.error);
    const handled =
      this.#onMouse === undefined && this.#onMouseAsync === undefined
        ? first.handled
        : fallback.value;
    return this.#receipt(event, "pointer", handled, first.targetId, null, null);
  }

  private async repeatWheelReceiptAsync(
    event: InputMouseEvent,
    first: InputInteractionReceipt,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    if (first.command !== null) {
      return this.#receipt(event, "pointer", first.handled, first.targetId, null, null);
    }
    const fallback = await invokeInputAsync(
      "mouse",
      this.#onMouseAsync ?? this.#onMouse,
      event,
      this.#lifecycle,
    );
    if (!fallback.ok) return failure(fallback.error);
    const handled =
      this.#onMouse === undefined && this.#onMouseAsync === undefined
        ? first.handled
        : fallback.value;
    return this.#receipt(event, "pointer", handled, first.targetId, null, null);
  }

  private mouseDispatchOptions(): MouseDispatchOptions<InputInteractionReceipt> {
    return {
      activePointer: this.#activePointer,
      commands: this.#commands,
      dispatcher: this.#dispatcher,
      focus: this.#focus,
      hitTester: this.#hitTester,
      onCommand: this.#onCommand,
      onCommandAsync: this.#onCommandAsync,
      onMouse: this.#onMouse,
      onMouseAsync: this.#onMouseAsync,
      lifecycle: this.#lifecycle,
      pointer: this.#pointer,
      pointerTargetAllowed: (targetId, ownerId) => this.pointerTargetAllowed(targetId, ownerId),
      beforeFocus: () => cancelInteractionComposition(this.lifecycleContext()),
      beforeFocusAsync: () => cancelInteractionCompositionAsync(this.lifecycleContext()),
      receipt: (event, handled, targetId, command, pointer) =>
        this.#receipt(event, "pointer", handled, targetId, command, null, pointer),
      setActivePointer: (activePointer) => {
        this.#activePointer = activePointer;
      },
      setPointerMetadata: (pointer) => {
        this.#lastPointerMetadata = pointer;
      },
    };
  }

  private dispatchFocus(event: InputFocusEvent): InteractionResult<InputInteractionReceipt> {
    return dispatchInteractionFocus(this.lifecycleContext(), event);
  }

  private dispatchFocusAsync(
    event: InputFocusEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionFocusAsync(this.lifecycleContext(), event);
  }

  private dispatchSignal(event: InputSignalEvent): InteractionResult<InputInteractionReceipt> {
    return dispatchInteractionSignal(this.lifecycleContext(), event);
  }

  private dispatchSignalAsync(
    event: InputSignalEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionSignalAsync(this.lifecycleContext(), event);
  }

  private dispatchResize(event: InputResizeEvent): InteractionResult<InputInteractionReceipt> {
    return dispatchInteractionResize(this.lifecycleContext(), event);
  }

  private dispatchText(event: InputTextEvent): InteractionResult<InputInteractionReceipt> {
    return dispatchInteractionText(this.lifecycleContext(), event);
  }

  private dispatchTextAsync(
    event: InputTextEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    return dispatchInteractionTextAsync(this.lifecycleContext(), event);
  }

  private dispatchPaste(event: InputPasteEvent): InteractionResult<InputInteractionReceipt> {
    const handled = dispatchPasteInput(event, this.#onPaste, this.#onPasteAsync !== undefined);
    if (!handled.ok) return handled;
    return pasteReceipt(event, handled.value, this.#focus.state.focusedNodeId, this.#receipt);
  }

  private async dispatchPasteAsync(
    event: InputPasteEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const handled = await dispatchPasteInputAsync(
      event,
      this.#onPasteAsync ?? this.#onPaste,
      this.#lifecycle,
    );
    if (!handled.ok) return handled;
    return pasteReceipt(event, handled.value, this.#focus.state.focusedNodeId, this.#receipt);
  }
}
