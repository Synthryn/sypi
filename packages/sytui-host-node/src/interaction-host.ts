import {
  KeyboardRouter,
  PointerRouter,
  type CommandRegistry,
  type CommandContext,
  type CommandDefinition,
  type CommandInvocation,
  type EventDispatcher,
  type FocusManager,
  type HitRegion,
  type HitTester,
  type FocusScopeDefinition,
  type InteractionTarget,
  type InteractionError,
  type InteractionInput,
  type InteractionResult,
  type KeyboardOutcome,
  type PointerOutcome,
} from "@sytui/core";
import type { AccessibilitySnapshot } from "@sytui/spec";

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
  readonly targets: readonly InteractionTarget[];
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
  #artifactSnapshot: InputInteractionArtifactSnapshot | null = null;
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
    // HitTester validates the complete candidate before replacing its map. Do
    // not publish the metadata until that validation succeeds.
    const replaced = this.#hitTester.replace(artifacts.hitRegions);
    if (!replaced.ok) return replaced;
    if (isCompleteArtifactSnapshot(artifacts)) {
      this.#artifactSnapshot = freezeArtifactSnapshot(artifacts);
    } else if (this.#artifactSnapshot !== null) {
      this.#artifactSnapshot = freezeArtifactSnapshot({
        ...this.#artifactSnapshot,
        hitRegions: artifacts.hitRegions,
      });
    }
    return replaced;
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
    targets: Object.freeze([...artifacts.targets]),
  });
}
