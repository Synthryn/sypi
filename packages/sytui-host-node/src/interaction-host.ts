import {
  KeyboardRouter,
  MAX_INTERACTION_DEPTH,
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
  handlerError,
  invokeCommandAsync,
  invokeCommandSync,
  invokeInputAsync,
  invokeInputSync,
} from "./interaction-handlers.ts";
import {
  InputInteractionPublicationLeaseManager,
  type InputInteractionPublicationLease,
} from "./interaction-lease.ts";
export type {
  InputInteractionArtifactLimits,
  InputInteractionArtifactPreparation,
  InputInteractionArtifactSnapshot,
  InputInteractionArtifacts,
  InputInteractionParent,
} from "./interaction-artifacts.ts";
export type { InputInteractionPublicationLease } from "./interaction-lease.ts";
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
  /** The focus manager's committed target after the latest dispatched input. */
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

export type InputInteractionHandlerResult = boolean | void;

export type InputInteractionKeyHandler = (event: InputKeyEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncKeyHandler = (
  event: InputKeyEvent,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

export type InputInteractionTextHandler = (event: InputTextEvent) => InputInteractionHandlerResult;

export type InputInteractionAsyncTextHandler = (
  event: InputTextEvent,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

export type InputInteractionPasteHandler = (
  event: InputPasteEvent,
) => InputInteractionHandlerResult;

export type InputInteractionAsyncPasteHandler = (
  event: InputPasteEvent,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

export interface InputInteractionHostOptions {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly onCommand?: (invocation: CommandInvocation) => undefined;
  readonly onCommandAsync?: (invocation: CommandInvocation) => undefined | Promise<void>;
  readonly onKey?: InputInteractionKeyHandler;
  readonly onKeyAsync?: InputInteractionAsyncKeyHandler;
  readonly onPaste?: InputInteractionPasteHandler;
  readonly onPasteAsync?: InputInteractionAsyncPasteHandler;
  readonly onResize?: (event: InputResizeEvent) => void;
  readonly onText?: InputInteractionTextHandler;
  readonly onTextAsync?: InputInteractionAsyncTextHandler;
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
) => undefined | Promise<void>;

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
  readonly #onPaste: InputInteractionPasteHandler | undefined;
  readonly #onPasteAsync: InputInteractionAsyncPasteHandler | undefined;
  readonly #onResize: ((event: InputResizeEvent) => void) | undefined;
  readonly #onText: InputInteractionTextHandler | undefined;
  readonly #onTextAsync: InputInteractionAsyncTextHandler | undefined;
  readonly #pointer: PointerRouter;
  readonly #artifactLimits: InputInteractionArtifactLimits;
  #artifactSnapshot: InputInteractionArtifactSnapshot | null = null;
  #artifactGeneration = 0;
  readonly #publicationLeases = new InputInteractionPublicationLeaseManager();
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
    this.#onCommandAsync = options.onCommandAsync;
    this.#onKey = options.onKey;
    this.#onKeyAsync = options.onKeyAsync;
    this.#onPaste = options.onPaste;
    this.#onPasteAsync = options.onPasteAsync;
    this.#onResize = options.onResize;
    this.#onText = options.onText;
    this.#onTextAsync = options.onTextAsync;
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
      const handler = invokeCommandSync(
        this.#onCommand,
        outcome.value.command,
        this.#onCommandAsync !== undefined,
      );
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
      const handler = invokeInputSync("key", this.#onKey, event, this.#onKeyAsync !== undefined);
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
      const handler = await invokeCommandAsync(
        this.#onCommandAsync ?? this.#onCommand,
        outcome.value.command,
      );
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
      const handler = await invokeInputAsync("key", this.#onKeyAsync ?? this.#onKey, event);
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
      if (hit.value !== null && this.pointerTargetAllowed(hit.value.targetId, hit.value.ownerId)) {
        const target = this.#dispatcher.getTarget(hit.value.ownerId);
        if (target?.focusable === true && target.visible && !target.disabled) {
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
            gesture: normalizedPointerGesture(event),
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
        ? this.dispatchPointerCommand(normalizedPointerCommandGesture(event), button, ownerId)
        : success(null);
    if (!command.ok) return failure(command.error);
    if (command.value !== null) {
      const handler = invokeCommandSync(
        this.#onCommand,
        command.value,
        this.#onCommandAsync !== undefined,
      );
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
      if (hit.value !== null && this.pointerTargetAllowed(hit.value.targetId, hit.value.ownerId)) {
        const target = this.#dispatcher.getTarget(hit.value.ownerId);
        if (target?.focusable === true && target.visible && !target.disabled) {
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
            gesture: normalizedPointerGesture(event),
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
        ? this.dispatchPointerCommand(normalizedPointerCommandGesture(event), button, ownerId)
        : success(null);
    if (!command.ok) return failure(command.error);
    if (command.value !== null) {
      const handler = await invokeCommandAsync(
        this.#onCommandAsync ?? this.#onCommand,
        command.value,
      );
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
    gesture: "activate" | "context" | "scroll",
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

  private pointerTargetAllowed(targetId: bigint, ownerId: bigint): boolean {
    return this.isInActiveModalTree(targetId) || this.isInActiveModalTree(ownerId);
  }

  private isInActiveModalTree(nodeId: bigint | null, depth = 0): boolean {
    if (nodeId === null || depth >= MAX_INTERACTION_DEPTH) return false;
    const target = this.#dispatcher.getTarget(nodeId);
    if (this.#focus.allowsNode(nodeId)) return true;
    if (target?.layer === "modal" && target.focusable) return false;
    return this.isInActiveModalTree(target?.parentId ?? null, depth + 1);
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
    const handled = invokeInputSync("text", this.#onText, event, this.#onTextAsync !== undefined);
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
    const handled = await invokeInputAsync("text", this.#onTextAsync ?? this.#onText, event);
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
    const handled = invokeInputSync(
      "paste",
      this.#onPaste,
      event,
      this.#onPasteAsync !== undefined,
    );
    if (!handled.ok) return handled;
    return this.receipt(event, "paste", handled.value, this.#focus.state.focusedNodeId, null, null);
  }

  private async dispatchPasteAsync(
    event: InputPasteEvent,
  ): Promise<InteractionResult<InputInteractionReceipt>> {
    const handled = await invokeInputAsync("paste", this.#onPasteAsync ?? this.#onPaste, event);
    if (!handled.ok) return handled;
    return this.receipt(event, "paste", handled.value, this.#focus.state.focusedNodeId, null, null);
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

function normalizedPointerGesture(event: InputMouseEvent): "activate" | "context" | "drag" {
  if (event.action === "move") return "drag";
  return event.button === "secondary" ? "context" : "activate";
}

function normalizedPointerCommandGesture(
  event: InputMouseEvent,
): "activate" | "context" | "scroll" {
  if (event.action === "wheel") return "scroll";
  return event.button === "secondary" ? "context" : "activate";
}

function isSinglePrintable(text: string): boolean {
  const codePoints = Array.from(text);
  const codePoint = codePoints[0]?.codePointAt(0);
  return (
    codePoints.length === 1 && codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f
  );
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
