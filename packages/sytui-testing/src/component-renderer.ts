import {
  type InputInteractionReceipt,
  type InputModifier,
  type InputMouseButton,
  type InputParserEvent,
} from "@sytui/host-node";
import type {
  AccessibilitySnapshot,
  CellFrame,
  SemanticSnapshot,
  SceneSnapshot,
} from "@sytui/spec";
import type { AppSource, UIComponent, UIElement } from "@sytui/jsx";

import type {
  ComponentTestError,
  ComponentTestErrorCode,
  ComponentTestInput,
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
  causeCode,
  ComponentTestActionHandlerMissing,
  ComponentTestRendererException,
  errorRecord,
  failure,
  inputError,
  success,
} from "./component-renderer-errors.ts";
import { elementFromInput, isAppSource, outputFor } from "./component-renderer-helpers.ts";
import { ComponentTestInteraction } from "./component-renderer-interaction.ts";
import { prepareComponentRender } from "./component-renderer-commit.ts";
import {
  checkedActionPolicy,
  checkedViewport,
  DEFAULT_COMPONENT_TEST_ROUTE_GENERATION,
  DEFAULT_COMPONENT_TEST_VIEWPORT,
} from "./component-renderer-options.ts";
import { ComponentTestSemanticTrace } from "./component-renderer-semantic.ts";
import { createUserEvent, userEvent } from "./component-renderer-user-event.ts";

export class ComponentTestRenderer<State = unknown> {
  readonly #options: ComponentTestRendererOptions;
  readonly #source: AppSource<State> | null;
  #interaction: ComponentTestInteraction | null = null;
  #element: UIElement | null;
  #output: ComponentTestOutput | null = null;
  #error: ComponentTestError | null = null;
  #status: ComponentTestSnapshot["status"] = "active";
  #revision = 0n;
  #viewport: ComponentTestViewport;
  #dirty = false;
  #scheduled: Promise<void> | null = null;
  #sourceUnsubscribers: (() => void)[] = [];
  #disposed = false;
  #constructing = true;
  readonly #semanticTrace = new ComponentTestSemanticTrace();

  constructor(input: ComponentTestInput<State>, options: ComponentTestRendererOptions = {}) {
    this.#options = Object.freeze({
      ...options,
      actionPolicy: checkedActionPolicy(options.actionPolicy),
    });
    const source = isAppSource<State>(input) ? input : null;
    this.#source = source;
    try {
      this.#viewport = checkedViewport(options.viewport ?? DEFAULT_COMPONENT_TEST_VIEWPORT);
      if (
        options.focusedNodeId !== undefined &&
        options.focusedNodeId !== null &&
        typeof options.focusedNodeId !== "bigint"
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
      if (
        options.focusedNodeId !== undefined &&
        options.focusedNodeId !== null &&
        (options.focusedNodeId < 0n || options.focusedNodeId > 18_446_744_073_709_551_615n)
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
      const interaction = new ComponentTestInteraction({
        captureInteractionError: (operation, received, cause) =>
          this.captureInteractionError(operation, received, cause),
        captureResizeFailure: (error) => this.#captureFailure(error),
        flush: () => this.#flushNow(),
        getOutput: () => this.#output,
        getScene: () => this.scene,
        isConstructing: () => this.#constructing,
        markDirty: () => this.#markDirty(),
        markDirtyIfDynamic: () => this.#markDirtyIfDynamic(),
        onReceipt: (receipt) => this.#recordReceipt(receipt),
        options: this.#options,
        requireActive: (operation) => this.requireActive(operation),
        routeGeneration: options.routeGeneration ?? DEFAULT_COMPONENT_TEST_ROUTE_GENERATION,
        setViewport: (viewport) => {
          this.#viewport = viewport;
        },
        viewport: this.#viewport,
      });
      this.#interaction = interaction;
      if (source !== null) {
        this.#sourceUnsubscribers.push(source.subscribe(() => this.#markDirty()));
      }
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
    const resizeError = await this.interaction().waitForResizeCallbacks();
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
    const resizeError = await this.interaction().waitForResizeCallbacks();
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
    causes.push(...(this.#interaction?.disposeSubscriptions() ?? []));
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
    return this.interaction().dispatch(event);
  }

  async dispatchKey(
    input:
      | string
      | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchKey(input);
  }

  async dispatchPaste(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchPaste(text);
  }

  async dispatchText(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchText(text);
  }

  async dispatchFill(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchFill(text);
  }

  async dispatchPointer(
    input: ComponentTestPointerInput,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchPointer(input);
  }

  async dispatchClick(
    column: number,
    row: number,
    options: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }> = {},
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchClick(column, row, options);
  }

  async dispatchResize(
    input: ComponentTestViewport | number,
    rows?: number,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.interaction().dispatchResize(input, rows);
  }

  get routeGeneration(): string {
    return this.#options.routeGeneration ?? DEFAULT_COMPONENT_TEST_ROUTE_GENERATION;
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

  #commitRender(operation: string): ComponentTestResult<ComponentTestOutput> {
    const active = this.requireActive(operation);
    if (!active.ok) return active;
    try {
      const element = this.currentElement();
      const prepared = prepareComponentRender({
        element,
        baseRevision: this.#output === null ? null : this.#revision,
        focusedNodeId:
          this.#revision === 0n && this.#options.focusedNodeId !== undefined
            ? this.#options.focusedNodeId
            : this.interaction().host.snapshot.focusedNodeId,
        inputSelection: this.#options.inputSelection,
        revision: this.#revision + 1n,
        sessionGeneration: this.#options.sessionGeneration ?? 1n,
        styleEnvironment: this.#options.styleEnvironment,
        theme: this.#options.theme,
        themeProfileHash: this.#options.themeProfileHash,
        unicodeProfile: this.#options.unicodeProfile,
        viewport: this.#viewport,
      });
      if (!prepared.ok)
        return this.captureError(operation, "component-test-render-failed", prepared.error);
      const published = this.interaction().host.replaceArtifacts(prepared.value.artifacts);
      if (!published.ok) {
        return this.captureInteractionError(operation, published.error.code, published.error);
      }
      if (this.#revision === 0n && this.#options.focusedNodeId !== undefined) {
        const focused = this.interaction().focus.focus(this.#options.focusedNodeId);
        if (!focused.ok) {
          return this.captureInteractionError(operation, focused.error.code, focused.error);
        }
      }
      this.#revision += 1n;
      this.#dirty = false;
      this.#output = outputFor(
        prepared.value.rendered,
        this.#semanticTrace.snapshot(),
        this.interaction().host.snapshot.focusedNodeId,
      );
      this.interaction().syncInputFocus();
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
    this.#semanticTrace.recordReceipt(receipt);
    if (this.#output !== null) {
      this.#output = this.#semanticTrace.applyToOutput(
        this.#output,
        this.interaction().host.snapshot.focusedNodeId,
      );
    }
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
    if (cause instanceof ComponentTestActionHandlerMissing) {
      return failure(
        errorRecord(
          "component-test-interaction-failed",
          operation,
          ["a registered semantic action handler"],
          [cause.commandId],
          'register the command in actions or actionRegistry, or set actionPolicy to "allow-unmanaged" for a render-only test',
          cause,
        ),
      );
    }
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
    for (const unsubscribe of this.#sourceUnsubscribers.splice(0)) {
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
    causes.push(...(this.#interaction?.disposeSubscriptions() ?? []));
    try {
      this.#source?.dispose();
    } catch (cause: unknown) {
      causes.push(cause);
    }
    if (causes.length > 0) {
      const cause = causes.length === 1 ? causes[0] : new AggregateError(causes);
      this.#error = errorRecord(
        "component-test-interaction-failed",
        "render.create.cleanup",
        ["non-throwing renderer cleanup callbacks"],
        [causeCode(cause)],
        "repair cleanup callbacks before creating the renderer again",
        cause,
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

  private interaction(): ComponentTestInteraction {
    const interaction = this.#interaction;
    if (interaction === null) throw new Error("component test interaction is not initialized");
    return interaction;
  }
}

export { ComponentTestRendererException } from "./component-renderer-errors.ts";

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
export { createUserEvent, userEvent };
export { getByRole, getByText, queryByRole, queryByText } from "./component-renderer-screen.ts";
