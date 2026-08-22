import {
  createFacadeInteractionHost,
  createInputInteractionArtifactSnapshot,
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
import type {
  AccessibilitySnapshot,
  CellFrame,
  SemanticEvent,
  SemanticSnapshot,
  SceneSnapshot,
} from "@sytui/spec";
import { type AppSource, type UIComponent, type UIElement, renderElement } from "@sytui/jsx";
import type { TextInputController } from "@sytui/controllers";
import type {
  ComponentTestError,
  ComponentTestErrorCode,
  ComponentTestInput,
  ComponentTestInputBinding,
  ComponentTestOutput,
  ComponentTestPointerInput,
  ComponentTestRendererOptions,
  ComponentTestResult,
  ComponentTestScreen,
  ComponentTestSnapshot,
  ComponentTestUserEvent,
  ComponentTestViewport,
} from "./component-renderer-types.ts";
import { createScreen } from "./component-renderer-screen.ts";
import {
  actionContext,
  actionInput,
  causeCode,
  checkedViewport,
  elementFromInput,
  errorRecord,
  failure,
  inputControllerKey,
  inputError,
  isAppSource,
  isNodeId,
  isViewport,
  modifierToCoreModifier,
  mouseGesture,
  outputFor,
  parseKeyInput,
  pointerInput,
  semanticFor,
  success,
} from "./component-renderer-helpers.ts";

const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const DEFAULT_ROUTE_GENERATION = "1";
const MAX_SEMANTIC_TRACE = 4_096;

export class ComponentTestRenderer<State = unknown> {
  readonly #options: ComponentTestRendererOptions;
  readonly #source: AppSource<State> | null;
  readonly #focus: FocusManager;
  readonly #interaction: InputInteractionHost;
  readonly #inputUnsubscribers: (() => void)[] = [];
  #element: UIElement | null;
  #output: ComponentTestOutput | null = null;
  #error: ComponentTestError | null = null;
  #status: ComponentTestSnapshot["status"] = "active";
  #revision = 0n;
  #viewport: ComponentTestViewport;
  #dirty = false;
  #scheduled: Promise<void> | null = null;
  #dispatchTail: Promise<void> = Promise.resolve();
  #pendingResizeCallbacks: Promise<ComponentTestError | null>[] = [];
  #disposed = false;
  #constructing = true;
  #semanticTrace: SemanticEvent[] = [];
  #semanticSequence = 0n;

  constructor(input: ComponentTestInput<State>, options: ComponentTestRendererOptions = {}) {
    this.#options = Object.freeze({ ...options });
    const source = isAppSource<State>(input) ? input : null;
    this.#source = source;
    try {
      this.#viewport = checkedViewport(options.viewport ?? DEFAULT_VIEWPORT);
      if (
        options.focusedNodeId !== undefined &&
        options.focusedNodeId !== null &&
        !isNodeId(options.focusedNodeId)
      ) {
        throw new ComponentTestRendererException(
          inputError(
            "render.focus",
            ["a non-negative uint64 node ID or null"],
            [String(options.focusedNodeId)],
            "focus an admitted semantic node or leave the option unset",
          ),
        );
      }
      this.#element = source === null ? elementFromInput(input, options.props) : null;
      this.#focus = new FocusManager();
      this.#interaction = createFacadeInteractionHost(
        {
          focus: this.#focus,
          onCommandAsync: async (invocation) => this.#dispatchCommand(invocation),
          onKeyAsync: (event) => this.#dispatchKey(event),
          onPasteAsync: (event) => this.#dispatchPaste(event),
          onResize: (event) => this.#handleResize(event),
          onTextAsync: (event) => this.#dispatchText(event),
        },
        this.#viewport,
        options.routeGeneration ?? DEFAULT_ROUTE_GENERATION,
      );
      if (source !== null) {
        const unsubscribe = source.subscribe(() => this.#markDirty());
        this.#inputUnsubscribers.push(unsubscribe);
      }
      for (const binding of options.inputBindings ?? []) this.subscribeInput(binding);
      const rendered = this.#commitRender("render.create");
      if (!rendered.ok) throw new ComponentTestRendererException(rendered.error);
      this.#constructing = false;
    } catch (cause: unknown) {
      this.#disposeConstructionResources();
      if (cause instanceof ComponentTestRendererException) throw cause;
      throw new ComponentTestRendererException(
        errorRecord(
          "component-test-render-failed",
          "render.create",
          ["a component that renders a complete semantic and frame output"],
          [causeCode(cause)],
          "repair the component or renderer options before retrying",
          cause,
        ),
      );
    }
  }

  get snapshot(): ComponentTestSnapshot {
    return Object.freeze({
      error: this.#error,
      output: this.#output,
      revision: this.#revision,
      status: this.#status,
    });
  }

  get output(): ComponentTestOutput {
    if (this.#output === null) throw new ComponentTestRendererException(this.missingOutputError());
    return this.#output;
  }

  get scene(): SceneSnapshot {
    return this.output.scene;
  }

  get semantic(): SemanticSnapshot {
    return this.output.semantic;
  }

  get accessibility(): AccessibilitySnapshot {
    return this.output.accessibility;
  }

  get frame(): CellFrame {
    return this.output.frame;
  }

  get cellFrame(): CellFrame {
    return this.output.cellFrame;
  }

  get user(): ComponentTestUserEvent {
    return createUserEvent(this);
  }

  get screen(): ComponentTestScreen {
    return createScreen(this);
  }

  rerender(input: UIElement | UIComponent): ComponentTestResult<ComponentTestOutput> {
    const active = this.requireActive("render.rerender");
    if (!active.ok) return active;
    if (this.#source !== null) {
      return failure(
        inputError(
          "render.rerender",
          ["a renderer created from a UIElement or UIComponent"],
          ["AppSource"],
          "update the AppSource snapshot and notify its subscribers instead",
        ),
      );
    }
    try {
      this.#element = elementFromInput(input, this.#options.props);
    } catch (cause: unknown) {
      return this.captureError("render.rerender", "component-test-invalid-input", cause);
    }
    return this.#commitRender("render.rerender");
  }

  async flush(): Promise<ComponentTestResult<ComponentTestOutput>> {
    return this.#flushNow();
  }

  async #flushNow(): Promise<ComponentTestResult<ComponentTestOutput>> {
    const active = this.requireActive("render.flush");
    if (!active.ok) return active;
    const resizeError = await this.#waitForResizeCallbacks();
    if (resizeError !== null) return failure(resizeError);
    await this.#waitForScheduled();
    const settled = this.requireActive("render.flush");
    if (!settled.ok) return settled;
    if (this.#dirty) {
      const rendered = this.#commitRender("render.flush");
      if (!rendered.ok) return rendered;
    }
    return this.#output === null
      ? this.captureError("render.flush", "component-test-render-failed", null)
      : success(this.#output);
  }

  async idle(): Promise<ComponentTestResult<null>> {
    return this.#idleNow();
  }

  async #idleNow(): Promise<ComponentTestResult<null>> {
    const active = this.requireActive("render.idle");
    if (!active.ok) return active;
    const resizeError = await this.#waitForResizeCallbacks();
    if (resizeError !== null) return failure(resizeError);
    await this.#waitForScheduled();
    const settled = this.requireActive("render.idle");
    if (!settled.ok) return settled;
    if (this.#dirty) {
      const rendered = this.#commitRender("render.idle");
      if (!rendered.ok) return rendered;
    }
    return success(null);
  }

  dispose(): ComponentTestResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#status = "disposed";
    this.#dirty = false;
    const causes = this.#disposeSubscriptions();
    try {
      this.#source?.dispose();
    } catch (error: unknown) {
      causes.push(error);
    }
    if (causes.length > 0) {
      const cause = causes.length === 1 ? causes[0] : new AggregateError(causes);
      const error = errorRecord(
        "component-test-interaction-failed",
        "render.dispose",
        ["non-throwing renderer cleanup callbacks"],
        [causeCode(cause)],
        "repair cleanup callbacks before disposing the renderer again",
        cause,
      );
      this.#error = error;
      return failure(error);
    }
    return success(null);
  }

  async dispatch(event: InputParserEvent): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const queued = this.#dispatchTail.then(() => this.#dispatchNow(event));
    this.#dispatchTail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  async #dispatchNow(
    event: InputParserEvent,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    try {
      return await this.#dispatchNowUnsafe(event);
    } catch (cause: unknown) {
      return this.captureInteractionError("user.dispatch", causeCode(cause), cause);
    }
  }

  async #dispatchNowUnsafe(
    event: InputParserEvent,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const active = this.requireActive("user.dispatch");
    if (!active.ok) return active;
    const result = await this.#interaction.dispatchAsync(event);
    if (!result.ok) {
      return this.captureInteractionError("user.dispatch", result.error.code, result.error);
    }
    const resizeError = await this.#waitForResizeCallbacks();
    if (resizeError !== null) return failure(resizeError);
    this.#recordReceipt(result.value);
    this.#syncInputFocus();
    const flushed = await this.#flushNow();
    if (!flushed.ok) return flushed;
    return success(result.value);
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
      routeGeneration: this.routeGeneration,
    });
  }

  async dispatchPaste(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    if (typeof text !== "string") {
      return failure(
        inputError("user.paste", ["text"], [typeof text], "paste a bounded string value"),
      );
    }
    return this.dispatch({ type: "paste", text, routeGeneration: this.routeGeneration });
  }

  async dispatchText(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    if (typeof text !== "string") {
      return failure(
        inputError("user.text", ["text"], [typeof text], "send a bounded string value"),
      );
    }
    return this.dispatch({ type: "text", text, routeGeneration: this.routeGeneration });
  }

  async dispatchPointer(
    input: ComponentTestPointerInput,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    const checked = pointerInput(input);
    if (!checked.ok) return checked;
    return this.dispatch({
      ...checked.value,
      routeGeneration: this.routeGeneration,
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
      routeGeneration: this.routeGeneration,
    });
  }

  get routeGeneration(): string {
    return this.#options.routeGeneration ?? DEFAULT_ROUTE_GENERATION;
  }

  async #dispatchCommand(invocation: CommandInvocation): Promise<void> {
    const commandId = invocation.commandId;
    const targetId = invocation.targetId;
    const target =
      commandId === null
        ? undefined
        : this.#output?.interaction.commandTargets.find(
            (candidate) => candidate.commandId === commandId,
          );
    const semanticCommandId = target?.semanticCommandId ?? commandId;
    if (
      semanticCommandId !== null &&
      this.#options.actionRegistry !== undefined &&
      targetId !== null
    ) {
      const input = actionInput(invocation);
      const dispatched = await this.#options.actionRegistry.dispatch(
        this.scene,
        targetId.toString(10),
        input,
      );
      if (!dispatched.ok) throw new Error(dispatched.error.code);
    }
    if (semanticCommandId !== null) {
      const handler = this.#options.actions?.[semanticCommandId];
      if (handler !== undefined)
        await handler(actionContext(invocation, target, semanticCommandId));
    }
    if (this.#options.onCommand !== undefined) await this.#options.onCommand(invocation);
    this.#markDirtyIfDynamic();
  }

  async #dispatchKey(event: InputKeyEvent): Promise<InputInteractionHandlerResult> {
    const customHandled = await this.#options.onKey?.(event);
    if (customHandled === true) return true;
    const binding = this.focusedInputBinding();
    if (binding === undefined) return false;
    const input = inputControllerKey(event, binding.multiline === true);
    if (input === null) return false;
    return this.dispatchController(binding.controller, input);
  }

  async #dispatchText(event: InputTextEvent): Promise<InputInteractionHandlerResult> {
    const customHandled = await this.#options.onText?.(event);
    if (customHandled === true) return true;
    const binding = this.focusedInputBinding();
    if (binding === undefined) return false;
    return this.dispatchController(binding.controller, {
      kind: "command",
      commandId: "input.insert",
      text: event.text,
    });
  }

  async #dispatchPaste(event: InputPasteEvent): Promise<InputInteractionHandlerResult> {
    const customHandled = await this.#options.onPaste?.(event);
    if (customHandled === true) return true;
    const binding = this.focusedInputBinding();
    if (binding === undefined) return false;
    return this.dispatchController(binding.controller, {
      kind: "command",
      commandId: "input.insert",
      text: event.text,
    });
  }

  #handleResize(event: InputResizeEvent): void {
    this.#viewport = checkedViewport({ columns: event.columns, rows: event.rows });
    const callback = this.#options.onResize?.(event);
    if (callback === undefined) {
      if (!this.#constructing) this.#markDirty();
      return;
    }
    const scheduleRender = !this.#constructing;
    this.#pendingResizeCallbacks.push(
      Promise.resolve(callback).then(
        () => {
          if (scheduleRender) this.#markDirty();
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
          this.#captureFailure(error);
          return error;
        },
      ),
    );
  }

  private dispatchController(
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
    this.#markDirtyIfDynamic();
    return true;
  }

  private subscribeInput(binding: ComponentTestInputBinding): void {
    if (!isNodeId(binding.nodeId))
      throw new ComponentTestRendererException(
        inputError(
          "render.input-binding",
          ["a non-negative uint64 node ID"],
          [String(binding.nodeId)],
          "bind an existing input node",
        ),
      );
    const unsubscribe = binding.controller.subscribe(() => this.#markDirty());
    this.#inputUnsubscribers.push(unsubscribe);
  }

  private focusedInputBinding(): ComponentTestInputBinding | undefined {
    const focused = this.#interaction.snapshot.focusedNodeId;
    if (focused === null) return undefined;
    return (this.#options.inputBindings ?? []).find((binding) => binding.nodeId === focused);
  }

  #syncInputFocus(): void {
    const focused = this.focusedInputBinding();
    for (const binding of this.#options.inputBindings ?? []) {
      const shouldFocus = binding === focused;
      const isFocused = binding.controller.snapshot.focused;
      if (shouldFocus === isFocused) continue;
      const result = binding.controller.dispatch({
        kind: "command",
        commandId: shouldFocus ? "input.focus" : "input.blur",
      });
      if (!result.ok) throw new Error(result.error.code);
      this.#markDirtyIfDynamic();
    }
  }

  #markDirty(): void {
    if (this.#disposed || this.#status !== "active") return;
    this.#dirty = true;
    if (this.#scheduled !== null) return;
    this.#scheduled = Promise.resolve().then(() => {
      this.#scheduled = null;
      if (this.#disposed || !this.#dirty) return undefined;
      const result = this.#commitRender("render.scheduled");
      if (!result.ok) this.#captureFailure(result.error);
      return undefined;
    });
  }

  #markDirtyIfDynamic(): void {
    if (this.#source !== null || (this.#options.inputBindings?.length ?? 0) > 0) this.#markDirty();
  }

  async #waitForScheduled(): Promise<void> {
    while (this.#scheduled !== null) await this.#scheduled;
  }

  async #waitForResizeCallbacks(): Promise<ComponentTestError | null> {
    const pending = this.#pendingResizeCallbacks.splice(0);
    if (pending.length === 0) return null;
    const results = await Promise.all(pending);
    return results.find((result) => result !== null) ?? null;
  }

  #commitRender(operation: string): ComponentTestResult<ComponentTestOutput> {
    const active = this.requireActive(operation);
    if (!active.ok) return active;
    try {
      const element = this.currentElement();
      const rendered = renderElement(element, {
        baseRevision: this.#output === null ? null : this.#revision,
        focusedNodeId:
          this.#revision === 0n && this.#options.focusedNodeId !== undefined
            ? this.#options.focusedNodeId
            : this.#interaction.snapshot.focusedNodeId,
        inputSelection: this.#options.inputSelection,
        revision: this.#revision + 1n,
        sessionGeneration: this.#options.sessionGeneration ?? 1n,
        styleEnvironment: this.#options.styleEnvironment,
        theme: this.#options.theme,
        themeProfileHash: this.#options.themeProfileHash,
        unicodeProfile: this.#options.unicodeProfile,
        viewport: this.#viewport,
      });
      if (!rendered.ok)
        return this.captureError(operation, "component-test-render-failed", rendered.error);
      const artifacts = createInputInteractionArtifactSnapshot(rendered.value.result);
      const published = this.#interaction.replaceArtifacts(artifacts);
      if (!published.ok) {
        return this.captureInteractionError(operation, published.error.code, published.error);
      }
      if (this.#revision === 0n && this.#options.focusedNodeId !== undefined) {
        const focused = this.#focus.focus(this.#options.focusedNodeId);
        if (!focused.ok) {
          return this.captureInteractionError(operation, focused.error.code, focused.error);
        }
      }
      this.#revision += 1n;
      this.#dirty = false;
      this.#output = outputFor(
        rendered.value,
        this.#semanticTrace,
        this.#interaction.snapshot.focusedNodeId,
      );
      this.#syncInputFocus();
      return success(this.#output);
    } catch (cause: unknown) {
      return this.captureError(operation, "component-test-render-failed", cause);
    }
  }

  private currentElement(): UIElement {
    if (this.#source === null) {
      if (this.#element === null) throw new Error("component test root is missing");
      return this.#element;
    }
    return this.#source.render(this.#source.getSnapshot(), { viewport: this.#viewport });
  }

  #recordReceipt(receipt: InputInteractionReceipt): void {
    const event = receipt.event;
    if (event.type === "key") {
      this.#appendSemantic({
        kind: "keyboard",
        key: event.key,
        modifiers: event.modifiers.map((modifier) => modifierToCoreModifier(modifier)),
        sequence: this.nextSemanticSequence(),
        targetId: (receipt.targetId ?? 0n).toString(10),
      });
    } else if (event.type === "mouse") {
      this.#appendSemantic({
        column: event.column,
        gesture: mouseGesture(event),
        kind: "pointer",
        row: event.row,
        sequence: this.nextSemanticSequence(),
        targetId: (receipt.targetId ?? 0n).toString(10),
      });
    }
    if (receipt.command !== null) {
      this.#appendSemantic({
        actionId: (receipt.command.actionId ?? 0n).toString(10),
        commandId: receipt.command.commandId,
        inputRoute: receipt.command.inputRoute,
        kind: "action",
        outcome: "completed",
        sequence: this.nextSemanticSequence(),
        targetId: (receipt.command.targetId ?? receipt.targetId ?? 0n).toString(10),
      });
    }
    if (this.#output !== null) {
      this.#output = Object.freeze({
        ...this.#output,
        semantic: semanticFor(
          this.#output.scene,
          this.#semanticTrace,
          this.#interaction.snapshot.focusedNodeId,
        ),
        semanticSnapshot: semanticFor(
          this.#output.scene,
          this.#semanticTrace,
          this.#interaction.snapshot.focusedNodeId,
        ),
      });
    }
  }

  #appendSemantic(event: SemanticEvent): void {
    if (this.#semanticTrace.length >= MAX_SEMANTIC_TRACE) this.#semanticTrace.shift();
    this.#semanticTrace.push(Object.freeze(event));
  }

  private nextSemanticSequence(): string {
    this.#semanticSequence += 1n;
    return this.#semanticSequence.toString(10);
  }

  private requireActive(operation: string): ComponentTestResult<null> {
    if (!this.#disposed && this.#status === "active") return success(null);
    if (this.#status === "failed" && this.#error !== null) return failure(this.#error);
    return failure(
      inputError(
        operation,
        ["an active component test renderer"],
        [this.#disposed ? "disposed" : this.#status],
        "create a new renderer before sending input",
        "component-test-disposed",
      ),
    );
  }

  private captureInteractionError(
    operation: string,
    received: string,
    cause: unknown,
  ): ComponentTestResult<never> {
    return failure(
      errorRecord(
        "component-test-interaction-failed",
        operation,
        ["an interaction host accepting the user event"],
        [received],
        "repair the semantic interaction route and retry the event",
        cause,
      ),
    );
  }

  private captureError<Value>(
    operation: string,
    code: ComponentTestErrorCode,
    cause: unknown,
  ): ComponentTestResult<Value> {
    const error = errorRecord(
      code,
      operation,
      ["a component that renders a complete semantic and frame output"],
      [causeCode(cause)],
      "repair the component or interaction callback before retrying",
      cause,
    );
    this.#captureFailure(error);
    return failure(error);
  }

  #captureFailure(error: ComponentTestError): void {
    if (this.#disposed) return;
    this.#error = error;
    this.#dirty = false;
    if (this.#status !== "disposed") this.#status = "failed";
  }

  #disposeSubscriptions(): unknown[] {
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

  #disposeConstructionResources(): void {
    this.#disposed = true;
    this.#status = "disposed";
    this.#dirty = false;
    const causes = this.#disposeSubscriptions();
    try {
      this.#source?.dispose();
    } catch (cause: unknown) {
      causes.push(cause);
    }
    if (causes.length > 0) {
      this.#error = errorRecord(
        "component-test-interaction-failed",
        "render.create.cleanup",
        ["non-throwing renderer cleanup callbacks"],
        [causeCode(causes.length === 1 ? causes[0] : new AggregateError(causes))],
        "repair cleanup callbacks before creating the renderer again",
        causes.length === 1 ? causes[0] : new AggregateError(causes),
      );
    }
  }

  private missingOutputError(): ComponentTestError {
    return errorRecord(
      "component-test-render-failed",
      "render.output",
      ["a completed component render"],
      ["no output"],
      "render a valid component before reading output",
      null,
    );
  }
}

export class ComponentTestRendererException extends Error {
  readonly error: ComponentTestError;

  constructor(error: ComponentTestError) {
    super(error.received.join(", "));
    this.name = "ComponentTestRendererException";
    this.error = error;
  }
}

export function renderComponent<State = unknown>(
  input: ComponentTestInput<State>,
  options: ComponentTestRendererOptions = {},
): ComponentTestRenderer<State> {
  return new ComponentTestRenderer<State>(input, options);
}

export const createComponentTestRenderer = renderComponent;
export const createTestRenderer = renderComponent;
export const renderTestComponent = renderComponent;
export const testRender = renderComponent;
export const render = renderComponent;

export function createUserEvent(renderer: ComponentTestRenderer): ComponentTestUserEvent {
  const events: ComponentTestUserEvent = {
    click: (column: number, row: number, options) => renderer.dispatchClick(column, row, options),
    flush: () => renderer.flush(),
    idle: () => renderer.idle(),
    keyboard: (input) => renderer.dispatchKey(input),
    paste: (text) => renderer.dispatchPaste(text),
    pointer: (input) => renderer.dispatchPointer(input),
    resize: (input, rows) => renderer.dispatchResize(input, rows),
    text: (text) => renderer.dispatchText(text),
  };
  return Object.freeze(events);
}

export const userEvent = createUserEvent;
