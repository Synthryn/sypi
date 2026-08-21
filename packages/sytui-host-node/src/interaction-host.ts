import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  KeyboardRouter,
  PointerRouter,
  type CommandContext,
  type CommandDefinition,
  type CommandInvocation,
  type HitRegion,
  type FocusScopeDefinition,
  type InteractionTarget,
  type InteractionError,
  type InteractionInput,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerOutcome,
} from "@sytui/core";
import type { AccessibilitySnapshot, Uint64String } from "@sytui/spec";

import type {
  InputFocusEvent,
  InputKeyEvent,
  InputMouseEvent,
  InputParserEvent,
  InputPasteEvent,
  InputResizeEvent,
  InputTextEvent,
} from "./index.ts";

const POINTER_ID = 0;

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

export interface InputInteractionArtifacts {
  readonly hitRegions: readonly HitRegion[];
}

export interface InputInteractionArtifactLimits {
  readonly maxCommands?: number;
  readonly maxBindings?: number;
  readonly maxTargets?: number;
  readonly maxScopes?: number;
  readonly maxRegions?: number;
  readonly rootScopeId?: string;
}

/**
 * A complete renderer interaction publication. The registries remain owned by
 * the host, while this immutable snapshot keeps one render's metadata tied to
 * its hit map and lets adapters publish a replacement in one operation.
 */
export interface InputInteractionArtifactSnapshot extends InputInteractionArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: readonly CommandDefinition[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly parents: readonly InputInteractionParent[];
  /** The scene revision rendered by the frame published with these artifacts. */
  readonly sceneRevision: Uint64String;
  /** The terminal UI session generation that owns this publication. */
  readonly sessionGeneration: Uint64String;
  readonly targets: readonly InteractionTarget[];
}

/**
 * A validated, not-yet-published render publication. Applications prepare a
 * complete interaction snapshot before writing its frame, then commit it only
 * after the terminal accepts that frame. The host rejects stale preparations.
 */
export interface InputInteractionArtifactPreparation {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly generation: number;
}

export interface InputInteractionParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

export interface InputInteractionHostSnapshot {
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

export type InputInteractionHandlerResult = boolean | void;

export type InputInteractionKeyHandler = (
  event: InputKeyEvent,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

export type InputInteractionTextHandler = (
  event: InputTextEvent,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

export type InputInteractionPasteHandler = (
  event: InputPasteEvent,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

export interface InputInteractionHostOptions {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  /** Match non-default registry bounds used by the supplied live registries. */
  readonly artifactLimits?: InputInteractionArtifactLimits;
  readonly onCommand?: (invocation: CommandInvocation) => void | Promise<void>;
  readonly onKey?: InputInteractionKeyHandler;
  readonly onPaste?: InputInteractionPasteHandler;
  readonly onResize?: (event: InputResizeEvent) => void;
  readonly onText?: InputInteractionTextHandler;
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

export type InputInteractionCommandHandler = (
  invocation: CommandInvocation,
) => void | Promise<void>;

export class InputInteractionHost {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;
  readonly #focus: FocusManager;
  readonly #hitTester: HitTester;
  readonly #keyboard: KeyboardRouter;
  readonly #onCommand: InputInteractionCommandHandler | undefined;
  readonly #onKey: InputInteractionKeyHandler | undefined;
  readonly #onPaste: InputInteractionPasteHandler | undefined;
  readonly #onResize: ((event: InputResizeEvent) => void) | undefined;
  readonly #onText: InputInteractionTextHandler | undefined;
  readonly #pointer: PointerRouter;
  readonly #artifactLimits: InputInteractionArtifactLimits;
  #artifactSnapshot: InputInteractionArtifactSnapshot | null = null;
  #artifactGeneration = 0;
  readonly #preparations = new WeakSet<InputInteractionArtifactPreparation>();
  #terminalFocused = true;
  #viewport: InputInteractionViewport | null = null;

  constructor(options: InputInteractionHostOptions) {
    this.#commands = options.commands;
    this.#dispatcher = options.dispatcher;
    this.#focus = options.focus;
    this.#hitTester = options.hitTester;
    this.#keyboard = new KeyboardRouter(options.commands, options.dispatcher);
    this.#onCommand = options.onCommand;
    this.#onKey = options.onKey;
    this.#onPaste = options.onPaste;
    this.#onResize = options.onResize;
    this.#onText = options.onText;
    this.#pointer = new PointerRouter(options.hitTester, options.dispatcher);
    this.#artifactLimits = Object.freeze({
      ...options.artifactLimits,
      rootScopeId: options.artifactLimits?.rootScopeId ?? options.focus.state.activeScopeId,
    });
  }

  get snapshot(): InputInteractionHostSnapshot {
    return Object.freeze({
      terminalFocused: this.#terminalFocused,
      viewport: this.#viewport,
    });
  }

  /** The last complete renderer publication accepted by this host. */
  get artifacts(): InputInteractionArtifactSnapshot | null {
    return this.#artifactSnapshot;
  }

  /**
   * Validate every interaction registry without changing the live host. The
   * returned preparation is committed by the app only after its frame write
   * completes, keeping the visible frame and dispatch graph on one revision.
   */
  prepareArtifacts(
    artifacts: InputInteractionArtifactSnapshot,
  ): InteractionResult<InputInteractionArtifactPreparation> {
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
    const preparation: InputInteractionArtifactPreparation = Object.freeze({
      artifacts: frozen,
      generation: this.#artifactGeneration,
    });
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
    const applied = this.applyArtifactRegistries(preparation.artifacts);
    if (!applied.ok) {
      const restored =
        previous === null
          ? this.failClosed(rootScopeIdFor(preparation.artifacts.focusScopes))
          : this.applyArtifactRegistries(previous);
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

  dispatch(event: InputParserEvent): InteractionResult<InputInteractionReceipt> {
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
      case "signal":
        return this.receipt(event, "ignored", false, null, null, null);
    }
  }

  async dispatchAsync(
    event: InputParserEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    switch (event.type) {
      case "key":
        return this.dispatchKeyAsync(event);
      case "mouse":
        return this.dispatchMouseAsync(event);
      case "focus":
        return this.dispatchFocus(event);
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
      case "signal":
        return this.receipt(event, "ignored", false, null, null, null);
    }
  }

  dispatchBatch(
    events: readonly InputParserEvent[],
  ): readonly InteractionResult<InputInteractionReceipt>[] {
    return Object.freeze(events.map((event) => this.dispatch(event)));
  }

  async dispatchBatchAsync(
    events: readonly InputParserEvent[],
  ): Promise<readonly InteractionResult<InputInteractionReceipt>[]> {
    const results: InteractionResult<InputInteractionReceipt>[] = [];
    for (const event of events) results.push(await this.dispatchAsync(event));
    return Object.freeze(results);
  }

  capturePointer(targetId: bigint): InteractionResult<boolean> {
    return this.#pointer.capture(POINTER_ID, targetId);
  }

  releasePointerCapture(): InteractionResult<boolean> {
    return this.#pointer.releaseCapture(POINTER_ID);
  }

  cancelPointer(): InteractionResult<PointerOutcome> {
    return this.#pointer.cancel(POINTER_ID);
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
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

  private applyArtifactRegistries(
    artifacts: InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    try {
      const commands = this.#commands.replace(artifacts.bindings);
      if (!commands.ok) return commands;
      const targets = this.#dispatcher.replaceTargets(artifacts.targets);
      if (!targets.ok) return targets;
      const scopes = this.#focus.replaceScopes(artifacts.focusScopes);
      if (!scopes.ok) return scopes;
      for (const scope of artifacts.focusScopes) {
        if (scope.modal !== true || this.#focus.state.modalScopeIds.includes(scope.id)) continue;
        const pushed = this.#focus.pushModal(scope.id, scope.invokerId);
        if (!pushed.ok) return pushed;
      }
      const hits = this.#hitTester.replace(artifacts.hitRegions);
      if (!hits.ok) return hits;
      return success(true);
    } catch (cause: unknown) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.replace",
          ["registries that accept the complete artifact snapshot"],
          [cause instanceof Error ? "registry threw an Error" : "registry threw an unknown value"],
          "repair the interaction artifact boundary before publishing again",
        ),
      );
    }
  }

  private failClosed(rootScopeId: string): InteractionResult<boolean> {
    try {
      const commands = this.#commands.replace([]);
      if (!commands.ok) return commands;
      const targets = this.#dispatcher.replaceTargets([]);
      if (!targets.ok) return targets;
      const scopes = this.#focus.replaceScopes([{ id: rootScopeId, nodeIds: [] }]);
      if (!scopes.ok) return scopes;
      const hits = this.#hitTester.replace([]);
      if (!hits.ok) return hits;
      return success(true);
    } catch (cause: unknown) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.fail-closed",
          ["registries that can be cleared safely"],
          [cause instanceof Error ? "registry threw an Error" : "registry threw an unknown value"],
          "recreate the interaction host before accepting input",
        ),
      );
    }
  }

  private dispatchKey(event: InputKeyEvent): InteractionResult<InputInteractionReceipt> {
    const input: Extract<InteractionInput, { readonly kind: "keyboard" }> = {
      kind: "keyboard",
      sequence: [
        {
          key: event.key,
          modifiers: event.modifiers.map((modifier) =>
            modifier === "ctrl" ? "control" : modifier,
          ),
        },
      ],
    };
    const outcome = this.#keyboard.dispatch(input, this.context("keyboard"));
    if (!outcome.ok) return failure(outcome.error);
    if (outcome.value.command !== null) {
      const handler = this.invokeCommandSync(outcome.value.command);
      if (!handler.ok) return handler;
    } else {
      const handler = this.invokeInputSync("key", this.#onKey, event);
      if (!handler.ok) return handler;
      return this.receipt(
        event,
        "keyboard",
        handler.value,
        outcome.value.targetId,
        null,
        outcome.value,
      );
    }
    return this.receipt(
      event,
      "keyboard",
      outcome.value.handled,
      outcome.value.targetId,
      outcome.value.command,
      outcome.value,
    );
  }

  private async dispatchKeyAsync(
    event: InputKeyEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const input: Extract<InteractionInput, { readonly kind: "keyboard" }> = {
      kind: "keyboard",
      sequence: [
        {
          key: event.key,
          modifiers: event.modifiers.map((modifier) =>
            modifier === "ctrl" ? "control" : modifier,
          ),
        },
      ],
    };
    const outcome = this.#keyboard.dispatch(input, this.context("keyboard"));
    if (!outcome.ok) return failure(outcome.error);
    if (outcome.value.command !== null) {
      const handler = await this.invokeCommandAsync(outcome.value.command);
      if (!handler.ok) return handler;
    } else {
      const handler = await this.invokeInputAsync("key", this.#onKey, event);
      if (!handler.ok) return handler;
      return this.receipt(
        event,
        "keyboard",
        handler.value,
        outcome.value.targetId,
        null,
        outcome.value,
      );
    }
    return this.receipt(
      event,
      "keyboard",
      outcome.value.handled,
      outcome.value.targetId,
      outcome.value.command,
      outcome.value,
    );
  }

  private dispatchMouse(event: InputMouseEvent): InteractionResult<InputInteractionReceipt> {
    const button =
      event.button === "none" ? null : event.button === "middle" ? "auxiliary" : event.button;
    if (event.action === "press") {
      const hit = this.#hitTester.hitTest(event.column, event.row);
      if (!hit.ok) return failure(hit.error);
      if (hit.value !== null) {
        const target = this.#dispatcher.getTarget(hit.value.ownerId);
        if (target?.focusable === true && !target.disabled) {
          const focused = this.#focus.focus(hit.value.ownerId);
          if (!focused.ok) return failure(focused.error);
        }
      }
    }
    const input: InteractionInput =
      event.action === "wheel"
        ? {
            kind: "wheel",
            pointerId: POINTER_ID,
            column: event.column,
            row: event.row,
            deltaColumn: 0,
            deltaRow: event.delta,
          }
        : {
            kind: "pointer",
            pointerId: POINTER_ID,
            phase: event.action,
            column: event.column,
            row: event.row,
            gesture: event.action === "move" ? "drag" : "activate",
            button,
          };
    const outcome =
      input.kind === "wheel"
        ? this.#pointer.wheel(input)
        : input.phase === "press"
          ? this.#pointer.press(input)
          : input.phase === "release"
            ? this.#pointer.release(input)
            : this.#pointer.move(input);
    if (!outcome.ok) return failure(outcome.error);
    const targetId = outcome.value.targetId;
    const ownerId = outcome.value.ownerId;
    const command =
      event.action === "wheel" || outcome.value.activated
        ? this.dispatchPointerCommand(
            event.action === "wheel" ? "scroll" : "activate",
            button,
            ownerId,
          )
        : success(null);
    if (!command.ok) return failure(command.error);
    if (command.value !== null) {
      const handler = this.invokeCommandSync(command.value);
      if (!handler.ok) return handler;
    }
    return this.receipt(
      event,
      "pointer",
      outcome.value.activated ||
        command.value !== null ||
        (outcome.value.event?.event.defaultPrevented ?? false),
      targetId,
      command.value,
      null,
      outcome.value,
    );
  }

  private async dispatchMouseAsync(
    event: InputMouseEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const button =
      event.button === "none" ? null : event.button === "middle" ? "auxiliary" : event.button;
    if (event.action === "press") {
      const hit = this.#hitTester.hitTest(event.column, event.row);
      if (!hit.ok) return failure(hit.error);
      if (hit.value !== null) {
        const target = this.#dispatcher.getTarget(hit.value.ownerId);
        if (target?.focusable === true && !target.disabled) {
          const focused = this.#focus.focus(hit.value.ownerId);
          if (!focused.ok) return failure(focused.error);
        }
      }
    }
    const input: InteractionInput =
      event.action === "wheel"
        ? {
            kind: "wheel",
            pointerId: POINTER_ID,
            column: event.column,
            row: event.row,
            deltaColumn: 0,
            deltaRow: event.delta,
          }
        : {
            kind: "pointer",
            pointerId: POINTER_ID,
            phase: event.action,
            column: event.column,
            row: event.row,
            gesture: event.action === "move" ? "drag" : "activate",
            button,
          };
    const outcome =
      input.kind === "wheel"
        ? this.#pointer.wheel(input)
        : input.phase === "press"
          ? this.#pointer.press(input)
          : input.phase === "release"
            ? this.#pointer.release(input)
            : this.#pointer.move(input);
    if (!outcome.ok) return failure(outcome.error);
    const ownerId = outcome.value.ownerId;
    const command =
      event.action === "wheel" || outcome.value.activated
        ? this.dispatchPointerCommand(
            event.action === "wheel" ? "scroll" : "activate",
            button,
            ownerId,
          )
        : success(null);
    if (!command.ok) return failure(command.error);
    if (command.value !== null) {
      const handler = await this.invokeCommandAsync(command.value);
      if (!handler.ok) return handler;
    }
    return this.receipt(
      event,
      "pointer",
      outcome.value.activated ||
        command.value !== null ||
        (outcome.value.event?.event.defaultPrevented ?? false),
      outcome.value.targetId,
      command.value,
      null,
      outcome.value,
    );
  }

  private dispatchPointerCommand(
    gesture: "activate" | "scroll",
    button: "auxiliary" | "primary" | "secondary" | null,
    ownerId: bigint | null,
  ): InteractionResult<CommandInvocation | null> {
    if (ownerId === null) return success(null);
    const command = this.#commands.dispatch(
      { kind: "pointer", gesture, button, targetId: ownerId },
      this.context("pointer"),
    );
    if (!command.ok && command.error.code === "interaction-command-missing") return success(null);
    return command;
  }

  private dispatchFocus(event: InputFocusEvent): InteractionResult<InputInteractionReceipt> {
    this.#terminalFocused = event.focused;
    return this.receipt(event, "focus", true, this.#focus.state.focusedNodeId, null, null);
  }

  private dispatchResize(event: InputResizeEvent): InteractionResult<InputInteractionReceipt> {
    try {
      this.#onResize?.(event);
    } catch (cause: unknown) {
      return failure(handlerError("resize", cause));
    }
    this.#viewport = Object.freeze({ columns: event.columns, rows: event.rows });
    return this.receipt(event, "resize", true, this.#focus.state.focusedNodeId, null, null);
  }

  private dispatchText(event: InputTextEvent): InteractionResult<InputInteractionReceipt> {
    const handled = this.invokeInputSync("text", this.#onText, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "text", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private async dispatchTextAsync(
    event: InputTextEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const handled = await this.invokeInputAsync("text", this.#onText, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "text", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private dispatchPaste(event: InputPasteEvent): InteractionResult<InputInteractionReceipt> {
    const handled = this.invokeInputSync("paste", this.#onPaste, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "paste", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private async dispatchPasteAsync(
    event: InputPasteEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const handled = await this.invokeInputAsync("paste", this.#onPaste, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "paste", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private invokeInputSync<Event>(
    operation: "key" | "paste" | "text",
    handler:
      | ((event: Event) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>)
      | undefined,
    event: Event,
  ): InteractionResult<boolean> {
    if (handler === undefined) return success(false);
    try {
      const result = handler(event);
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch(() => undefined);
        return failure(handlerError(operation, result));
      }
      return success(result !== false);
    } catch (cause: unknown) {
      return failure(handlerError(operation, cause));
    }
  }

  private async invokeInputAsync<Event>(
    operation: "key" | "paste" | "text",
    handler:
      | ((event: Event) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>)
      | undefined,
    event: Event,
  ): Promise<InteractionResult<boolean>> {
    if (handler === undefined) return success(false);
    try {
      const result = await handler(event);
      return success(result !== false);
    } catch (cause: unknown) {
      return failure(handlerError(operation, cause));
    }
  }

  private invokeCommandSync(invocation: CommandInvocation): InteractionResult<null> {
    if (this.#onCommand === undefined) return success(null);
    try {
      const result = this.#onCommand(invocation);
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch(() => undefined);
        return failure(handlerError("command", result));
      }
      return success(null);
    } catch (cause: unknown) {
      return failure(handlerError("command", cause));
    }
  }

  private async invokeCommandAsync(
    invocation: CommandInvocation,
  ): Promise<InteractionResult<null>> {
    if (this.#onCommand === undefined) return success(null);
    try {
      await this.#onCommand(invocation);
      return success(null);
    } catch (cause: unknown) {
      return failure(handlerError("command", cause));
    }
  }

  private context(inputRoute: "keyboard" | "pointer"): CommandContext {
    const state = this.#focus.state;
    return {
      focusedNodeId: state.focusedNodeId,
      modalScopeId: state.modalScopeIds.at(-1) ?? null,
      selectedNodeIds: state.selectedNodeIds,
      inputRoute,
    };
  }

  private receipt(
    event: InputParserEvent,
    route: InputInteractionRoute,
    handled: boolean,
    targetId: bigint | null,
    command: CommandInvocation | null,
    keyboard: KeyboardOutcome | null,
    pointer: PointerOutcome | null = null,
  ): InteractionResult<InputInteractionReceipt> {
    return success(
      Object.freeze({
        command,
        event,
        handled,
        keyboard,
        pointer,
        route,
        targetId,
        terminalFocused: this.#terminalFocused,
        viewport: this.#viewport,
      }),
    );
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { readonly then?: unknown };
  return typeof candidate.then === "function";
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function handlerError(operation: string, cause: unknown): InteractionError {
  const received =
    cause instanceof Error ? "handler threw an Error" : "handler threw an unknown value";
  return Object.freeze({
    code: "interaction-event-failed" as const,
    operation: `interaction.input.${operation}`,
    expected: Object.freeze([`a non-throwing ${operation} input handler`]),
    received: Object.freeze([received]),
    remedy: `repair the ${operation} input handler before dispatching input again`,
    severity: "error" as const,
    redacted: true as const,
  });
}

function isCompleteArtifactSnapshot(
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
): artifacts is InputInteractionArtifactSnapshot {
  return (
    "accessibility" in artifacts &&
    "bindings" in artifacts &&
    "focusOrder" in artifacts &&
    "focusScopes" in artifacts &&
    "parents" in artifacts &&
    "targets" in artifacts
  );
}

function validateArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  limits: InputInteractionArtifactLimits,
): InteractionResult<boolean> {
  try {
    const commands = new CommandRegistry({
      maxBindings: limits.maxBindings,
      maxCommands: limits.maxCommands,
    }).replace(artifacts.bindings);
    if (!commands.ok) return commands;
    const targets = new EventDispatcher({ maxTargets: limits.maxTargets }).replaceTargets(
      artifacts.targets,
    );
    if (!targets.ok) return targets;
    const rootScopeId = limits.rootScopeId ?? rootScopeIdFor(artifacts.focusScopes);
    const scopes = new FocusManager({
      maxScopes: limits.maxScopes,
      rootScopeId,
    }).replaceScopes(artifacts.focusScopes);
    if (!scopes.ok) return scopes;
    const hits = new HitTester({ maxRegions: limits.maxRegions }).replace(artifacts.hitRegions);
    if (!hits.ok) return hits;
    return validateArtifactReferences(artifacts);
  } catch (cause: unknown) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.validate",
        ["a structurally valid interaction artifact snapshot"],
        [cause instanceof Error ? "invalid artifact value" : "unknown artifact value"],
        "derive a complete artifact snapshot from one committed scene",
      ),
    );
  }
}

function rootScopeIdFor(scopes: readonly FocusScopeDefinition[]): string {
  return (
    scopes.find((scope) => scope.id === "root")?.id ??
    scopes.find((scope) => scope.parentId === undefined || scope.parentId === null)?.id ??
    "root"
  );
}

function validateArtifactReferences(
  artifacts: InputInteractionArtifactSnapshot,
): InteractionResult<boolean> {
  if (!isCanonicalUint64(artifacts.sceneRevision)) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["a canonical scene revision"],
        [artifacts.sceneRevision],
        "derive the artifact identity from the rendered CellFrame",
      ),
    );
  }
  if (!isCanonicalUint64(artifacts.sessionGeneration)) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["a canonical session generation"],
        [artifacts.sessionGeneration],
        "derive the artifact identity from the rendered SceneSnapshot",
      ),
    );
  }
  if (artifacts.accessibility.revision !== artifacts.sceneRevision) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["accessibility and artifact scene revisions to match"],
        [artifacts.accessibility.revision, artifacts.sceneRevision],
        "derive all complete artifacts from one rendered scene revision",
      ),
    );
  }
  if (artifacts.accessibility.sessionGeneration !== artifacts.sessionGeneration) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["accessibility and artifact session generations to match"],
        [artifacts.accessibility.sessionGeneration, artifacts.sessionGeneration],
        "derive all complete artifacts from one terminal UI session",
      ),
    );
  }
  const targets = new Map<string, InteractionTarget>();
  for (const target of artifacts.targets) {
    if (typeof target.nodeId !== "bigint") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.targets",
          ["bigint target IDs"],
          ["non-bigint target ID"],
          "preserve semantic node IDs as bigint values",
        ),
      );
    }
    targets.set(target.nodeId.toString(10), target);
  }

  const parents = new Map<string, bigint | null>();
  for (const parent of artifacts.parents) {
    if (typeof parent.childId !== "bigint") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["bigint child IDs"],
          ["non-bigint child ID"],
          "derive parent metadata from the same semantic target set",
        ),
      );
    }
    const childKey = parent.childId.toString(10);
    if (!targets.has(childKey) || parents.has(childKey)) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["one parent record for every admitted target"],
          [childKey],
          "emit parent metadata once for each target in the scene",
        ),
      );
    }
    const target = targets.get(childKey);
    const targetParent = target?.parentId ?? null;
    if (parent.parentId !== targetParent) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["parent metadata matching each target parentId"],
          [childKey],
          "derive target and parent registries from the same scene",
        ),
      );
    }
    parents.set(childKey, parent.parentId);
  }
  if (parents.size !== targets.size) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.parents",
        ["parent metadata for every target"],
        [String(parents.size), String(targets.size)],
        "emit a complete target ancestry with the artifact snapshot",
      ),
    );
  }

  const focusOrder = new Set<string>();
  for (const nodeId of artifacts.focusOrder) {
    const key = nodeId.toString(10);
    const target = targets.get(key);
    if (target === undefined || !target.focusable || target.disabled || focusOrder.has(key)) {
      return failure(
        artifactError(
          "interaction-focus-invalid",
          "interaction.artifacts.focus-order",
          ["unique enabled focusable targets"],
          [key],
          "derive focus order from enabled focusable targets",
        ),
      );
    }
    focusOrder.add(key);
  }
  for (const scope of artifacts.focusScopes) {
    for (const nodeId of scope.nodeIds) {
      const key = nodeId.toString(10);
      const target = targets.get(key);
      if (target === undefined || !target.focusable || target.disabled) {
        return failure(
          artifactError(
            "interaction-focus-invalid",
            "interaction.artifacts.focus-scope",
            ["scope nodes that are enabled focusable targets"],
            [scope.id, key],
            "derive focus scopes from the target interaction state",
          ),
        );
      }
    }
  }
  for (const binding of artifacts.bindings) {
    if (
      binding.targetId !== undefined &&
      binding.targetId !== null &&
      !targets.has(binding.targetId.toString(10))
    ) {
      return failure(
        artifactError(
          "interaction-command-invalid",
          "interaction.artifacts.bindings",
          ["command target IDs admitted by the target registry"],
          [binding.id],
          "derive command bindings and targets from one scene revision",
        ),
      );
    }
  }
  for (const region of artifacts.hitRegions) {
    if (!targets.has(region.targetId.toString(10)) || !targets.has(region.ownerId.toString(10))) {
      return failure(
        artifactError(
          "interaction-hit-test-invalid",
          "interaction.artifacts.hit-regions",
          ["hit targets and owners admitted by the target registry"],
          [region.targetId.toString(10), region.ownerId.toString(10)],
          "derive hit regions from the same target registry as input dispatch",
        ),
      );
    }
  }
  return success(true);
}

function artifactError(
  code: InteractionError["code"],
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function freezeArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  return Object.freeze({
    accessibility: artifacts.accessibility,
    bindings: Object.freeze([...artifacts.bindings]),
    focusOrder: Object.freeze([...artifacts.focusOrder]),
    focusScopes: Object.freeze([...artifacts.focusScopes]),
    hitRegions: Object.freeze([...artifacts.hitRegions]),
    parents: Object.freeze([...artifacts.parents]),
    sceneRevision: artifacts.sceneRevision,
    sessionGeneration: artifacts.sessionGeneration,
    targets: Object.freeze([...artifacts.targets]),
  });
}

function isCanonicalUint64(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/u.test(value) && BigInt(value) <= 18_446_744_073_709_551_615n;
}
