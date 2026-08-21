import {
  KeyboardRouter,
  PointerRouter,
  type CommandRegistry,
  type CommandContext,
  type CommandInvocation,
  type EventDispatcher,
  type FocusManager,
  type HitTester,
  type InteractionError,
  type InteractionInput,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerOutcome,
} from "@sytui/core";
import type {
  InputFocusEvent,
  InputKeyEvent,
  InputMouseEvent,
  InputParserEvent,
  InputPasteEvent,
  InputResizeEvent,
  InputTextEvent,
} from "./index.ts";

import {
  artifactError,
  freezeArtifactSnapshot,
  isCompleteArtifactSnapshot,
  rootScopeIdFor,
  validateArtifactSnapshot,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";

export type {
  InputInteractionArtifactLimits,
  InputInteractionArtifactPreparation,
  InputInteractionArtifactSnapshot,
  InputInteractionArtifacts,
  InputInteractionParent,
} from "./interaction-artifacts.ts";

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
      if (event.key === "escape") {
        const escaped = this.#focus.handleEscape();
        if (!escaped.ok) return failure(escaped.error);
        if (escaped.value.handled) {
          return this.receipt(event, "keyboard", true, outcome.value.targetId, null, outcome.value);
        }
      }
      if (event.key === "tab" || event.key === "previous") {
        const moved = this.#focus.move(event.key === "tab" ? "next" : "previous");
        if (!moved.ok) return failure(moved.error);
        if (moved.value !== null) {
          return this.receipt(event, "keyboard", true, moved.value, null, outcome.value);
        }
      }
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
      if (event.key === "escape") {
        const escaped = this.#focus.handleEscape();
        if (!escaped.ok) return failure(escaped.error);
        if (escaped.value.handled) {
          return this.receipt(event, "keyboard", true, outcome.value.targetId, null, outcome.value);
        }
      }
      if (event.key === "tab" || event.key === "previous") {
        const moved = this.#focus.move(event.key === "tab" ? "next" : "previous");
        if (!moved.ok) return failure(moved.error);
        if (moved.value !== null) {
          return this.receipt(event, "keyboard", true, moved.value, null, outcome.value);
        }
      }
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
    if (!this.focusedTextInput() && isSinglePrintable(event.text)) {
      const keyboard = this.dispatchKey(printableKeyEvent(event));
      if (!keyboard.ok || keyboard.value.handled) return keyboard;
    }
    const handled = this.invokeInputSync("text", this.#onText, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "text", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private async dispatchTextAsync(
    event: InputTextEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    if (!this.focusedTextInput() && isSinglePrintable(event.text)) {
      const keyboard = await this.dispatchKeyAsync(printableKeyEvent(event));
      if (!keyboard.ok || keyboard.value.handled) return keyboard;
    }
    const handled = await this.invokeInputAsync("text", this.#onText, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "text", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private focusedTextInput(): boolean {
    const focusedNodeId = this.#focus.state.focusedNodeId;
    if (focusedNodeId === null || this.#artifactSnapshot === null) return false;
    const focused = this.#artifactSnapshot.accessibility.nodes.find(
      (node) => node.id === focusedNodeId.toString(10),
    );
    return focused?.role === "textbox";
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

function isSinglePrintable(text: string): boolean {
  const codePoints = Array.from(text);
  const codePoint = codePoints[0]?.codePointAt(0);
  return codePoints.length === 1 && codePoint !== undefined && codePoint >= 0x20;
}

function printableKeyEvent(event: InputTextEvent): InputKeyEvent {
  return Object.freeze({
    type: "key",
    key: event.text,
    modifiers: Object.freeze([]),
    routeGeneration: event.routeGeneration,
  });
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
