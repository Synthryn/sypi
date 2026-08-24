import {
  createFacadeInteractionHost,
  type InputInteractionHandlerResult,
  type InputInteractionHost,
  type InputInteractionReceipt,
  type InputKeyEvent,
  type InputMouseButton,
  type InputModifier,
  type InputParserEvent,
  type InputPasteEvent,
  type InputResizeEvent,
  type InputTextEvent,
} from "@sytui/host-node";
import { FocusManager, type CommandInvocation } from "@sytui/core";
import type { SceneSnapshot } from "@sytui/spec";
import type { TextInputController } from "@sytui/controllers";

import type {
  ComponentTestError,
  ComponentTestInputBinding,
  ComponentTestOutput,
  ComponentTestPointerInput,
  ComponentTestRendererOptions,
  ComponentTestResult,
  ComponentTestViewport,
} from "./component-renderer-types.ts";
import { actionContext, actionInput } from "./component-renderer-actions.ts";
import {
  causeCode,
  errorRecord,
  failure,
  inputError,
  missingActionHandler,
  success,
  ComponentTestRendererException,
} from "./component-renderer-errors.ts";
import {
  checkedTextInput,
  inputControllerKey,
  parseKeyInput,
  pointerInput,
} from "./component-renderer-input.ts";
import {
  checkedViewport,
  DEFAULT_COMPONENT_TEST_ACTION_POLICY,
  isNodeId,
  isViewport,
} from "./component-renderer-options.ts";

export interface ComponentTestInteractionCallbacks {
  readonly options: ComponentTestRendererOptions;
  readonly viewport: ComponentTestViewport;
  readonly routeGeneration: string;
  readonly getOutput: () => ComponentTestOutput | null;
  readonly getScene: () => SceneSnapshot;
  readonly setViewport: (viewport: ComponentTestViewport) => void;
  readonly isConstructing: () => boolean;
  readonly requireActive: (operation: string) => ComponentTestResult<null>;
  readonly markDirty: () => void;
  readonly markDirtyIfDynamic: () => void;
  readonly onReceipt: (receipt: InputInteractionReceipt) => void;
  readonly flush: () => Promise<ComponentTestResult<ComponentTestOutput>>;
  readonly captureInteractionError: (
    operation: string,
    received: string,
    cause: unknown,
  ) => ComponentTestResult<never>;
  readonly captureResizeFailure: (error: ComponentTestError) => void;
}

/** Owns the host-facing event queue and input-controller bridge for a render. */
export class ComponentTestInteraction {
  readonly #callbacks: ComponentTestInteractionCallbacks;
  readonly #options: ComponentTestRendererOptions;
  readonly #focus: FocusManager;
  readonly #host: InputInteractionHost;
  readonly #inputUnsubscribers: (() => void)[] = [];
  #dispatchTail: Promise<void> | null = null;
  #pendingResizeCallbacks: Promise<ComponentTestError | null>[] = [];
  #pendingActionError: Error | null = null;

  constructor(callbacks: ComponentTestInteractionCallbacks) {
    this.#callbacks = callbacks;
    this.#options = callbacks.options;
    this.#focus = new FocusManager();
    this.#host = createFacadeInteractionHost(
      {
        focus: this.#focus,
        onCommandAsync: async (invocation) => this.#dispatchCommand(invocation),
        onKeyAsync: (event) => this.#dispatchKey(event),
        onPasteAsync: (event) => this.#dispatchPaste(event),
        onResize: (event) => this.#handleResize(event),
        onTextAsync: (event) => this.#dispatchText(event),
      },
      callbacks.viewport,
      callbacks.routeGeneration,
    );
    try {
      for (const binding of this.#options.inputBindings ?? []) this.#subscribeInput(binding);
    } catch (cause: unknown) {
      this.disposeSubscriptions();
      throw cause;
    }
  }

  get focus(): FocusManager {
    return this.#focus;
  }

  get host(): InputInteractionHost {
    return this.#host;
  }

  async dispatch(event: InputParserEvent): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const queued =
      this.#dispatchTail === null
        ? this.#dispatchNow(event)
        : this.#dispatchTail.then(() => this.#dispatchNow(event));
    // The queue is intentionally kept alive after a failed event so a later
    // caller receives the renderer's settled failure rather than an unhandled
    // rejection from an earlier dispatch.
    const settled = queued.then(
      () => undefined,
      () => undefined,
    );
    this.#dispatchTail = settled;
    return queued;
  }

  async dispatchKey(
    input:
      | string
      | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const parsed = parseKeyInput(input);
    if (!parsed.ok) return parsed;
    return this.dispatch({
      type: "key",
      key: parsed.value.key,
      modifiers: parsed.value.modifiers,
      routeGeneration: this.#callbacks.routeGeneration,
    });
  }

  async dispatchPaste(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const checked = checkedTextInput(text, "user.paste");
    if (!checked.ok) return checked;
    return this.dispatch({
      type: "paste",
      text: checked.value,
      routeGeneration: this.#callbacks.routeGeneration,
    });
  }

  async dispatchText(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const checked = checkedTextInput(text, "user.text");
    if (!checked.ok) return checked;
    return this.dispatch({
      type: "text",
      text: checked.value,
      routeGeneration: this.#callbacks.routeGeneration,
    });
  }

  async dispatchFill(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const active = this.#callbacks.requireActive("user.fill");
    if (!active.ok) return active;
    const checked = checkedTextInput(text, "user.fill");
    if (!checked.ok) return checked;
    const binding = this.#focusedInputBinding();
    if (binding === undefined) {
      return failure(
        inputError(
          "user.fill",
          ["a focused text input binding"],
          ["none"],
          "focus a bound text input before filling it",
        ),
      );
    }
    const snapshot = binding.controller.snapshot;
    if (checked.value.length > snapshot.maxLength) {
      return failure(
        inputError(
          "user.fill",
          [`text no longer than ${snapshot.maxLength} characters`],
          [`${checked.value.length} characters`],
          "send text within the focused input maximum",
        ),
      );
    }
    const selected = await this.dispatchKey({ key: "a", modifiers: ["meta"] });
    if (!selected.ok) return selected;
    const selectedSnapshot = binding.controller.snapshot;
    if (
      !selected.value.handled ||
      selectedSnapshot.selectionStart !== 0 ||
      selectedSnapshot.selectionEnd !== snapshot.value.length
    ) {
      return failure(
        inputError(
          "user.fill",
          ["a focused text input accepting select-all"],
          ["select-all was not applied"],
          "focus a bound text input that supports select-all",
        ),
      );
    }
    const cleared = await this.dispatchKey("Backspace");
    if (!cleared.ok) return cleared;
    if (!cleared.value.handled || binding.controller.snapshot.value.length !== 0) {
      return failure(
        inputError(
          "user.fill",
          ["a focused text input accepting deletion"],
          ["the current value was not cleared"],
          "focus a bound text input that supports deletion",
        ),
      );
    }
    const inserted = await this.dispatchText(checked.value);
    if (!inserted.ok) return inserted;
    if (binding.controller.snapshot.value !== checked.value) {
      return failure(
        inputError(
          "user.fill",
          ["the requested text in the focused input"],
          [`${binding.controller.snapshot.value.length} characters`],
          "use a focused text input that accepts text events",
        ),
      );
    }
    return inserted;
  }

  async dispatchPointer(
    input: ComponentTestPointerInput,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const checked = pointerInput(input);
    if (!checked.ok) return checked;
    return this.dispatch({
      ...checked.value,
      routeGeneration: this.#callbacks.routeGeneration,
      type: "mouse",
    });
  }

  async dispatchClick(
    column: number,
    row: number,
    options: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }> = {},
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const button = options.button ?? "primary";
    const press = await this.dispatchPointer({
      button,
      column,
      modifiers: options.modifiers,
      row,
      action: "press",
    });
    if (!press.ok) return press;
    return this.dispatchPointer({
      button,
      column,
      modifiers: options.modifiers,
      row,
      action: "release",
    });
  }

  async dispatchResize(
    input: ComponentTestViewport | number,
    rows?: number,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const viewport = typeof input === "number" ? { columns: input, rows } : input;
    if (!isViewport(viewport)) {
      return failure(
        inputError(
          "user.resize",
          ["positive integer columns and rows"],
          [JSON.stringify(viewport)],
          "resize with a bounded cell viewport",
        ),
      );
    }
    return this.dispatch({
      type: "resize",
      columns: viewport.columns,
      rows: viewport.rows,
      routeGeneration: this.#callbacks.routeGeneration,
    });
  }

  syncInputFocus(): void {
    const focused = this.#focusedInputBinding();
    for (const binding of this.#options.inputBindings ?? []) {
      const shouldFocus = binding === focused;
      const isFocused = binding.controller.snapshot.focused;
      if (shouldFocus === isFocused) continue;
      const result = binding.controller.dispatch({
        kind: "command",
        commandId: shouldFocus ? "input.focus" : "input.blur",
      });
      if (!result.ok) throw new Error(result.error.code);
      this.#callbacks.markDirtyIfDynamic();
    }
  }

  async waitForResizeCallbacks(): Promise<ComponentTestError | null> {
    const pending = this.#pendingResizeCallbacks.splice(0);
    if (pending.length === 0) return null;
    const results = await Promise.all(pending);
    return results.find((result) => result !== null) ?? null;
  }

  disposeSubscriptions(): unknown[] {
    const causes: unknown[] = [];
    for (const unsubscribe of this.#inputUnsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch (cause: unknown) {
        causes.push(cause);
      }
    }
    return causes;
  }

  async #dispatchNow(
    event: InputParserEvent,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    try {
      return await this.#dispatchNowUnsafe(event);
    } catch (cause: unknown) {
      return this.#callbacks.captureInteractionError("user.dispatch", causeCode(cause), cause);
    }
  }

  async #dispatchNowUnsafe(
    event: InputParserEvent,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const active = this.#callbacks.requireActive("user.dispatch");
    if (!active.ok) return active;
    this.#pendingActionError = null;
    const result = await this.#host.dispatchAsync(event);
    if (!result.ok) {
      const actionError = this.#pendingActionError;
      this.#pendingActionError = null;
      return this.#callbacks.captureInteractionError(
        "user.dispatch",
        result.error.code,
        actionError ?? result.error,
      );
    }
    const resizeError = await this.waitForResizeCallbacks();
    if (resizeError !== null) return failure(resizeError);
    this.#callbacks.onReceipt(result.value);
    this.syncInputFocus();
    const flushed = await this.#callbacks.flush();
    if (!flushed.ok) return flushed;
    return success(result.value);
  }

  async #dispatchCommand(invocation: CommandInvocation): Promise<void> {
    const commandId = invocation.commandId;
    const output = this.#callbacks.getOutput();
    const target =
      commandId === null
        ? undefined
        : output?.interaction.commandTargets.find((candidate) => candidate.commandId === commandId);
    const semanticCommandId = target?.semanticCommandId ?? commandId;
    const targetId = invocation.targetId;
    let actionHandled = false;
    if (
      semanticCommandId !== null &&
      this.#options.actionRegistry !== undefined &&
      targetId !== null
    ) {
      const dispatched = await this.#options.actionRegistry.dispatch(
        this.#callbacks.getScene(),
        targetId.toString(10),
        actionInput(invocation),
      );
      if (!dispatched.ok && dispatched.error.code !== "action-handler-missing") {
        throw new Error(dispatched.error.code);
      }
      actionHandled = dispatched.ok;
    }
    if (semanticCommandId !== null) {
      const handler = this.#options.actions?.[semanticCommandId];
      if (handler !== undefined) {
        await handler(actionContext(invocation, target, semanticCommandId));
        actionHandled = true;
      }
    }
    if (this.#options.onCommand !== undefined) await this.#options.onCommand(invocation);
    if (
      semanticCommandId !== null &&
      !actionHandled &&
      (this.#options.actionPolicy ?? DEFAULT_COMPONENT_TEST_ACTION_POLICY) === "strict"
    ) {
      const error = missingActionHandler(semanticCommandId);
      this.#pendingActionError = error;
      throw error;
    }
    this.#callbacks.markDirtyIfDynamic();
  }

  async #dispatchKey(event: InputKeyEvent): Promise<InputInteractionHandlerResult> {
    const customHandled = await this.#options.onKey?.(event);
    if (customHandled === true) return true;
    const binding = this.#focusedInputBinding();
    if (binding === undefined) return false;
    const input = inputControllerKey(event, binding.multiline === true);
    if (input === null) return false;
    return this.#dispatchController(binding.controller, input);
  }

  async #dispatchText(event: InputTextEvent): Promise<InputInteractionHandlerResult> {
    const customHandled = await this.#options.onText?.(event);
    if (customHandled === true) return true;
    const binding = this.#focusedInputBinding();
    if (binding === undefined) return false;
    return this.#dispatchController(binding.controller, {
      kind: "command",
      commandId: "input.insert",
      text: event.text,
    });
  }

  async #dispatchPaste(event: InputPasteEvent): Promise<InputInteractionHandlerResult> {
    const customHandled = await this.#options.onPaste?.(event);
    if (customHandled === true) return true;
    const binding = this.#focusedInputBinding();
    if (binding === undefined) return false;
    return this.#dispatchController(binding.controller, {
      kind: "command",
      commandId: "input.insert",
      text: event.text,
    });
  }

  #handleResize(event: InputResizeEvent): void {
    const viewport = checkedViewport({ columns: event.columns, rows: event.rows });
    this.#callbacks.setViewport(viewport);
    const callback = this.#options.onResize?.(event);
    if (callback === undefined) {
      if (!this.#callbacks.isConstructing()) this.#callbacks.markDirty();
      return;
    }
    const scheduleRender = !this.#callbacks.isConstructing();
    this.#pendingResizeCallbacks.push(
      Promise.resolve(callback).then(
        () => {
          if (scheduleRender) this.#callbacks.markDirty();
          return null;
        },
        (cause: unknown) => {
          const error = errorRecord(
            "component-test-interaction-failed",
            "user.resize",
            ["a resize callback that completes"],
            [causeCode(cause)],
            "repair the resize callback before retrying",
            cause,
          );
          this.#callbacks.captureResizeFailure(error);
          return error;
        },
      ),
    );
  }

  #dispatchController(
    controller: TextInputController,
    input: Parameters<TextInputController["dispatch"]>[0],
  ): boolean {
    const result = controller.dispatch(input);
    if (!result.ok) {
      if (
        input.kind === "command" &&
        input.commandId === "input.insert" &&
        result.error.operation === "input.insert"
      ) {
        return true;
      }
      throw new Error(result.error.code);
    }
    this.#callbacks.markDirtyIfDynamic();
    return true;
  }

  #subscribeInput(binding: ComponentTestInputBinding): void {
    if (!isNodeId(binding.nodeId))
      throw new ComponentTestRendererException(
        inputError(
          "render.input-binding",
          ["a non-negative uint64 node ID"],
          [String(binding.nodeId)],
          "bind an existing input node",
        ),
      );
    const unsubscribe = binding.controller.subscribe(() => this.#callbacks.markDirty());
    this.#inputUnsubscribers.push(unsubscribe);
  }

  #focusedInputBinding(): ComponentTestInputBinding | undefined {
    const focused = this.#host.snapshot.focusedNodeId;
    if (focused === null) return undefined;
    return (this.#options.inputBindings ?? []).find((binding) => binding.nodeId === focused);
  }
}
