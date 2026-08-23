import { catchError, createRoot, createSignal } from "solid-js";
import { type Renderer } from "solid-js/universal";
import {
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractError,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";
import type {
  InputCursorSelection,
  NormalizedScene,
  SceneRenderInteraction,
  StyleEnvironment,
  StyleTheme,
  UnicodeProfileId,
} from "@sytui/core";
import { renderElement, type UIElement } from "@sytui/jsx";
import { deriveSceneArtifacts } from "./artifacts.ts";
import {
  createSolidHostRenderer,
  type SolidHostElement,
  type SolidHostNode,
  type SolidHostRenderer,
  type SolidHostText,
} from "./renderer.ts";
import { normalizeProjectedScene, type SceneProjectionOptions } from "./scene.ts";

const DEFAULT_MAX_LISTENERS = 1_024;
const MAX_TRACE_RECORDS = 4_096;

export interface SolidViewport {
  readonly columns: number;
  readonly rows: number;
}

export type SolidProps = Readonly<Record<string, unknown>>;

export interface SolidRenderContext {
  readonly createElement: (type: string) => SolidHostElement;
  readonly createTextNode: (value: string) => SolidHostText;
  readonly insertNode: (parent: SolidHostNode, node: SolidHostNode, anchor?: SolidHostNode) => void;
  readonly insert: <Value>(
    parent: SolidHostNode,
    accessor: (() => Value) | Value,
    marker?: SolidHostNode | null,
    initial?: unknown,
  ) => SolidHostNode | undefined;
  readonly spread: <Value>(
    node: SolidHostNode,
    accessor: (() => Value) | Value,
    skipChildren?: boolean,
  ) => void;
  readonly createComponent: <Props>(
    component: (props: Props) => SolidHostNode,
    props: Props,
  ) => SolidHostNode;
  readonly memo: <Value>(fn: () => Value, equal?: boolean) => () => Value;
  readonly mergeProps: (...sources: unknown[]) => unknown;
  readonly use: <Argument, Value>(
    fn: (element: SolidHostNode, argument: Argument) => Value,
    element: SolidHostNode,
    argument: Argument,
  ) => Value;
  readonly setProp: <Value>(
    node: SolidHostNode,
    name: string,
    value: Value,
    previous?: Value,
  ) => Value;
  readonly effect: <Value>(fn: (previous?: Value) => Value, initial?: Value) => void;
}

export type SolidComponent = (props: SolidProps, context: SolidRenderContext) => SolidHostNode;

export interface SolidMountOptions {
  readonly inputSelection?: InputCursorSelection | null;
  readonly sessionGeneration?: bigint;
  readonly styleEnvironment?: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly viewport?: SolidViewport;
  readonly focusedNodeId?: bigint | null;
  readonly rootProps?: SolidProps;
  readonly maxListeners?: number;
  readonly projectScene?: SolidSceneProjector;
}

export interface SolidSceneProjectionOptions extends SceneProjectionOptions {
  readonly inputSelection?: InputCursorSelection | null;
  readonly styleEnvironment?: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
}

export type SolidSceneProjector = (
  element: UIElement,
  options: SolidSceneProjectionOptions,
) => ContractResult<SceneSnapshot>;

export interface SolidSceneTransaction {
  readonly element: UIElement;
  readonly normalized: NormalizedScene;
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

export type SolidLifecyclePhase = "commit" | "dispose" | "error" | "mount";

export interface SolidLifecycleTrace {
  readonly sequence: bigint;
  readonly phase: SolidLifecyclePhase;
  readonly revision: bigint | null;
  readonly outcome: "completed" | "failed";
  readonly errorCode: string | null;
}

export type SolidAdapterErrorCode =
  | "solid-adapter-disposed"
  | "solid-adapter-invalid-input"
  | "solid-adapter-listener-failed"
  | "solid-adapter-project-failed"
  | "solid-adapter-render-failed";

export interface SolidAdapterError {
  readonly code: SolidAdapterErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly cause: Readonly<{
    readonly kind: "error" | "unknown";
    readonly name: string;
    readonly messageLength: number | null;
    readonly redacted: true;
  }> | null;
  readonly redacted: true;
}

export type SolidAdapterResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: SolidAdapterError }>;

export interface SolidMountSnapshot {
  readonly status: "active" | "disposed" | "failed";
  readonly revision: bigint;
  readonly transaction: SolidSceneTransaction | null;
  readonly error: SolidAdapterError | null;
}

export interface SolidMountedApp {
  readonly snapshot: SolidMountSnapshot;
  readonly transaction: SolidSceneTransaction | null;
  subscribe(listener: (snapshot: SolidMountSnapshot) => void): () => void;
  flush(): Promise<SolidAdapterResult<SolidSceneTransaction>>;
  dispose(): SolidAdapterResult<null>;
  drainLifecycleTrace(): readonly SolidLifecycleTrace[];
}

export function tryMountSolid(
  component: SolidComponent,
  options: SolidMountOptions = {},
): SolidAdapterResult<SolidMountedApp> {
  try {
    return success(new SolidMount(component, options));
  } catch (cause: unknown) {
    if (cause instanceof SolidAdapterException) return failure(cause.error);
    return failure(
      adapterError(
        "solid-adapter-render-failed",
        "solid.mount",
        ["a Solid component that renders supported terminal primitives"],
        [describeCause(cause)],
        "repair the component or use a supported terminal primitive tree",
        cause,
      ),
    );
  }
}

export function mountSolid(
  component: SolidComponent,
  options: SolidMountOptions = {},
): SolidMountedApp {
  const result = tryMountSolid(component, options);
  if (!result.ok) throw new SolidAdapterException(result.error);
  return result.value;
}

export { createSolidHostRenderer } from "./renderer.ts";
export { normalizeProjectedScene, projectElement } from "./scene.ts";
export type { SceneProjectionOptions } from "./scene.ts";
export { deriveSceneArtifacts } from "./artifacts.ts";
export type {
  SolidHostElement,
  SolidHostNode,
  SolidHostRenderer,
  SolidHostText,
} from "./renderer.ts";

class SolidMount implements SolidMountedApp {
  readonly #component: SolidComponent;
  readonly #options: Required<
    Pick<SolidMountOptions, "sessionGeneration" | "viewport" | "focusedNodeId">
  > &
    SolidMountOptions;
  readonly #host: SolidHostRenderer;
  readonly #root: SolidHostElement;
  readonly #renderer: Renderer<SolidHostNode>;
  readonly #disposeSolid: () => void;
  readonly #context: SolidRenderContext;
  readonly #listeners: Array<(snapshot: SolidMountSnapshot) => void> = [];
  readonly #trace: SolidLifecycleTrace[] = [];
  #snapshot: SolidMountSnapshot = Object.freeze({
    status: "active",
    revision: 0n,
    transaction: null,
    error: null,
  });
  #phase: "active" | "disposed" | "failed" | "mounting" = "mounting";
  #dirty = false;
  #scheduled = false;
  #nextRevision = 1n;
  #traceSequence = 0n;
  #error: SolidAdapterError | null = null;

  constructor(component: SolidComponent, options: SolidMountOptions) {
    if (typeof component !== "function") {
      throw new SolidAdapterException(
        adapterError(
          "solid-adapter-invalid-input",
          "solid.mount",
          ["a Solid component function"],
          [typeof component],
          "pass a function accepted by Solid Universal createComponent",
          null,
        ),
      );
    }
    this.#component = component;
    this.#options = {
      ...options,
      sessionGeneration: options.sessionGeneration ?? 1n,
      viewport: options.viewport ?? { columns: 80, rows: 24 },
      focusedNodeId: options.focusedNodeId ?? null,
    };
    validateMountOptions(this.#options);
    this.#host = createSolidHostRenderer(() => this.markDirty());
    this.#root = this.#host.createRoot();
    this.#renderer = this.#host.renderer;
    validateReactiveRuntime(this.#renderer);
    this.#context = createRenderContext(this.#renderer);
    const renderComponent = (props: SolidProps): SolidHostNode =>
      this.#component(props, this.#context);
    this.#disposeSolid = createRoot((dispose) => {
      catchError(
        () => {
          const rendered = this.#renderer.createComponent(
            renderComponent,
            cloneRootProps(options.rootProps),
          );
          this.#renderer.insertNode(this.#root, rendered);
        },
        (cause) => this.captureError("solid.render", cause),
      );
      return dispose;
    });
    const renderError = this.#error;
    if (renderError !== null) {
      const cleanupError = this.cleanup("solid.mount.cleanup");
      const mountFailure = composeMountFailure(renderError, cleanupError);
      this.record("mount", 0n, "failed", mountFailure.code);
      throw new SolidAdapterException(mountFailure);
    }
    this.#phase = "active";
    this.record("mount", 0n, "completed", null);
    const committed = this.commit();
    if (!committed.ok) {
      const cleanupError = this.cleanup("solid.mount.cleanup");
      throw new SolidAdapterException(composeMountFailure(committed.error, cleanupError));
    }
  }

  get snapshot(): SolidMountSnapshot {
    return this.#snapshot;
  }

  get transaction(): SolidSceneTransaction | null {
    return this.#snapshot.transaction;
  }

  subscribe(listener: (snapshot: SolidMountSnapshot) => void): () => void {
    if (this.#phase === "disposed") return () => undefined;
    const maxListeners = this.#options.maxListeners ?? DEFAULT_MAX_LISTENERS;
    if (this.#listeners.length >= maxListeners) {
      throw new SolidAdapterException(
        adapterError(
          "solid-adapter-invalid-input",
          "solid.subscribe",
          [`at most ${maxListeners} listeners`],
          [String(this.#listeners.length + 1)],
          "remove an unused adapter subscriber before adding another",
          null,
        ),
      );
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  async flush(): Promise<SolidAdapterResult<SolidSceneTransaction>> {
    if (this.#phase === "disposed") return failure(this.disposedError("solid.flush"));
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    if (this.#phase === "failed") return failure(this.#error ?? renderFailure("solid.flush"));
    if (this.#dirty) {
      const committed = this.commit();
      if (!committed.ok) return committed;
    }
    const transaction = this.#snapshot.transaction;
    return transaction === null ? failure(renderFailure("solid.flush")) : success(transaction);
  }

  dispose(): SolidAdapterResult<null> {
    if (this.#phase === "disposed") return success(null);
    this.#phase = "disposed";
    this.#scheduled = false;
    const cleanupError = this.cleanup("solid.dispose");
    const error = cleanupError ?? this.#error;
    this.#error = error;
    this.#snapshot = this.makeSnapshot(this.#snapshot.revision, null, error);
    this.record(
      "dispose",
      this.#snapshot.revision,
      error === null ? "completed" : "failed",
      error?.code ?? null,
    );
    return error === null ? success(null) : failure(error);
  }

  drainLifecycleTrace(): readonly SolidLifecycleTrace[] {
    const trace = Object.freeze([...this.#trace]);
    this.#trace.length = 0;
    return trace;
  }

  private markDirty(): void {
    if (this.#phase === "disposed" || this.#phase === "failed") return;
    this.#dirty = true;
    if (this.#phase !== "active" || this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.#phase !== "active" || !this.#dirty) return;
      const result = this.commit();
      if (!result.ok) this.#error = result.error;
    });
  }

  private commit(): SolidAdapterResult<SolidSceneTransaction> {
    if (this.#phase !== "active") return failure(this.disposedError("solid.commit"));
    this.#dirty = false;
    const previousSnapshot = this.#snapshot;
    const revision = this.#nextRevision;
    const baseRevision =
      previousSnapshot.transaction?.scene.revision === undefined
        ? null
        : BigInt(previousSnapshot.transaction.scene.revision);
    try {
      const element = this.#host.toElement(this.#root);
      const renderOptions = {
        sessionGeneration: this.#options.sessionGeneration,
        revision,
        baseRevision,
        viewport: this.#options.viewport,
        focusedNodeId: this.#options.focusedNodeId,
        inputSelection: this.#options.inputSelection,
        styleEnvironment: this.#options.styleEnvironment,
        theme: this.#options.theme,
        themeProfileHash: this.#options.themeProfileHash,
        unicodeProfile: this.#options.unicodeProfile,
      };
      let scene: SceneSnapshot;
      let accessibility: AccessibilitySnapshot;
      let cellFrame: CellFrame;
      let interaction: SceneRenderInteraction;
      if (this.#options.projectScene === undefined) {
        const rendered = renderElement(element, renderOptions);
        if (!rendered.ok) return this.projectFailure(rendered.error, revision);
        scene = rendered.value.scene;
        accessibility = rendered.value.result.accessibility;
        cellFrame = rendered.value.cellFrame;
        interaction = rendered.value.interaction;
      } else {
        const projected = this.#options.projectScene(element, renderOptions);
        if (!projected.ok) return this.projectFailure(projected.error, revision);
        scene = projected.value;
        const artifacts = deriveSceneArtifacts(scene, {
          focusedNodeId: this.#options.focusedNodeId,
          inputSelection: this.#options.inputSelection,
          viewport: this.#options.viewport,
          styleEnvironment: this.#options.styleEnvironment,
          theme: this.#options.theme,
          themeProfileHash: this.#options.themeProfileHash,
          unicodeProfile: this.#options.unicodeProfile,
        });
        if (!artifacts.ok) return this.projectFailure(artifacts.error, revision);
        accessibility = artifacts.value.accessibility;
        cellFrame = artifacts.value.cellFrame;
        interaction = artifacts.value.interaction;
      }
      const normalized = normalizeProjectedScene(scene);
      if (!normalized.ok) return this.projectFailure(normalized.error, revision);
      const transaction = Object.freeze({
        element,
        normalized: normalized.value,
        scene,
        accessibility,
        cellFrame,
        interaction,
      });
      this.#nextRevision += 1n;
      this.#snapshot = this.makeSnapshot(revision, transaction, null);
      this.record("commit", revision, "completed", null);
      this.notify();
      return success(transaction);
    } catch (cause: unknown) {
      const error = adapterError(
        "solid-adapter-project-failed",
        "solid.commit",
        ["one complete validated scene transaction"],
        [describeCause(cause)],
        "repair the renderer tree or scene projection and retry",
        cause,
      );
      this.#error = error;
      this.#phase = "failed";
      this.#snapshot = this.makeSnapshot(
        previousSnapshot.revision,
        previousSnapshot.transaction,
        error,
      );
      this.record("commit", revision, "failed", error.code);
      this.notify();
      return failure(error);
    }
  }

  private projectFailure(error: ContractError, revision: bigint): SolidAdapterResult<never> {
    const adapter = adapterError(
      "solid-adapter-project-failed",
      "solid.commit",
      ["one complete validated scene transaction"],
      [error.code, ...error.received],
      error.remedy,
      null,
    );
    this.#error = adapter;
    this.#phase = "failed";
    this.#snapshot = this.makeSnapshot(
      this.#snapshot.revision,
      this.#snapshot.transaction,
      adapter,
    );
    this.record("commit", revision, "failed", adapter.code);
    this.notify();
    return failure(adapter);
  }

  private captureError(operation: string, cause: unknown): void {
    const error = adapterError(
      "solid-adapter-render-failed",
      operation,
      ["a Solid component without an uncaught render, effect, or lifecycle error"],
      [describeCause(cause)],
      "repair the component error and mount a fresh adapter instance",
      cause,
    );
    this.#error = error;
    if (this.#phase === "active" || this.#phase === "mounting") {
      this.#phase = "failed";
      this.#snapshot = this.makeSnapshot(
        this.#snapshot.revision,
        this.#snapshot.transaction,
        error,
      );
      this.record("error", this.#snapshot.revision, "failed", error.code);
      this.notify();
      return;
    }
    this.record("error", this.#snapshot.revision, "failed", error.code);
  }

  private cleanup(operation: string): SolidAdapterError | null {
    let cleanupError: SolidAdapterError | null = null;
    try {
      this.#disposeSolid();
    } catch (cause: unknown) {
      cleanupError = adapterError(
        "solid-adapter-render-failed",
        operation,
        ["a Solid root that disposes with bounded cleanup"],
        [describeCause(cause)],
        "repair the component cleanup before mounting it again",
        cause,
      );
    } finally {
      this.#host.clear(this.#root);
      this.#listeners.length = 0;
    }
    return cleanupError;
  }

  private notify(): void {
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        const error = adapterError(
          "solid-adapter-listener-failed",
          "solid.notify",
          ["a non-throwing Solid adapter subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before committing another scene",
          cause,
        );
        this.#error = error;
        this.record("error", this.#snapshot.revision, "failed", error.code);
      }
    }
  }

  private makeSnapshot(
    revision: bigint,
    transaction: SolidSceneTransaction | null,
    error: SolidAdapterError | null,
  ): SolidMountSnapshot {
    return Object.freeze({
      status: this.#phase === "disposed" ? "disposed" : error === null ? "active" : "failed",
      revision,
      transaction,
      error,
    });
  }

  private disposedError(operation: string): SolidAdapterError {
    return adapterError(
      "solid-adapter-disposed",
      operation,
      ["an active Solid adapter mount"],
      ["disposed"],
      "create a fresh Solid adapter mount",
      null,
    );
  }

  private record(
    phase: SolidLifecyclePhase,
    revision: bigint | null,
    outcome: "completed" | "failed",
    errorCode: string | null,
  ): void {
    if (this.#trace.length >= MAX_TRACE_RECORDS) this.#trace.shift();
    this.#trace.push(
      Object.freeze({
        sequence: this.#traceSequence,
        phase,
        revision,
        outcome,
        errorCode,
      }),
    );
    this.#traceSequence += 1n;
  }
}

function createRenderContext(renderer: Renderer<SolidHostNode>): SolidRenderContext {
  return Object.freeze({
    createElement: (type: string): SolidHostElement => {
      const node = renderer.createElement(type);
      if (node.kind !== "element") throw new Error("Solid renderer returned a text element");
      return node;
    },
    createTextNode: (value: string): SolidHostText => {
      const node = renderer.createTextNode(value);
      if (node.kind !== "text") throw new Error("Solid renderer returned an element text node");
      return node;
    },
    insertNode: (parent: SolidHostNode, node: SolidHostNode, anchor?: SolidHostNode): void => {
      renderer.insertNode(parent, node, anchor);
    },
    insert: <Value>(
      parent: SolidHostNode,
      accessor: (() => Value) | Value,
      marker?: SolidHostNode | null,
      initial?: unknown,
    ): SolidHostNode | undefined => renderer.insert(parent, accessor, marker, initial),
    spread: <Value>(
      node: SolidHostNode,
      accessor: (() => Value) | Value,
      skipChildren?: boolean,
    ): void => {
      renderer.spread(node, accessor, skipChildren);
    },
    createComponent: <Props>(
      component: (props: Props) => SolidHostNode,
      props: Props,
    ): SolidHostNode => renderer.createComponent(component, props),
    memo: <Value>(fn: () => Value, equal = false): (() => Value) => renderer.memo(fn, equal),
    mergeProps: (...sources: unknown[]): unknown => renderer.mergeProps(...sources),
    use: <Argument, Value>(
      fn: (element: SolidHostNode, argument: Argument) => Value,
      element: SolidHostNode,
      argument: Argument,
    ): Value => renderer.use(fn, element, argument),
    setProp: <Value>(node: SolidHostNode, name: string, value: Value, previous?: Value): Value =>
      renderer.setProp(node, name, value, previous),
    effect: <Value>(fn: (previous?: Value) => Value, initial?: Value): void => {
      renderer.effect(fn, initial);
    },
  });
}

function validateReactiveRuntime(renderer: Renderer<SolidHostNode>): void {
  const [value, setValue] = createSignal(0);
  let observed = -1;
  const dispose = createRoot((disposeRoot) => {
    renderer.effect(() => {
      observed = value();
      return observed;
    });
    return disposeRoot;
  });
  try {
    setValue(1);
  } finally {
    dispose();
  }
  if (observed === 1) return;
  throw new SolidAdapterException(
    adapterError(
      "solid-adapter-invalid-input",
      "solid.mount.runtime",
      ["a reactive Solid client condition for the Universal renderer"],
      ["non-reactive Solid server condition"],
      "run Node with --conditions=browser or configure an equivalent Solid client condition",
      null,
    ),
  );
}

function validateMountOptions(options: SolidMountOptions): void {
  if (options.projectScene !== undefined && typeof options.projectScene !== "function") {
    throw new SolidAdapterException(
      adapterError(
        "solid-adapter-invalid-input",
        "solid.mount.options",
        ["a scene projector function"],
        [typeof options.projectScene],
        "provide a scene projector function or omit it to use the canonical renderer",
        null,
      ),
    );
  }
  if (options.sessionGeneration === undefined || options.sessionGeneration < 0n) {
    throw new SolidAdapterException(
      adapterError(
        "solid-adapter-invalid-input",
        "solid.mount.options",
        ["a non-negative session generation"],
        [String(options.sessionGeneration)],
        "provide a non-negative session generation",
        null,
      ),
    );
  }
  const viewport = options.viewport;
  if (
    viewport === undefined ||
    !Number.isSafeInteger(viewport.columns) ||
    !Number.isSafeInteger(viewport.rows) ||
    viewport.columns < 0 ||
    viewport.rows < 0 ||
    viewport.columns > 32_768 ||
    viewport.rows > 32_768
  ) {
    throw new SolidAdapterException(
      adapterError(
        "solid-adapter-invalid-input",
        "solid.mount.options",
        ["a bounded non-negative cell viewport"],
        [JSON.stringify(viewport)],
        "provide viewport dimensions between 0 and 32768",
        null,
      ),
    );
  }
  const maxListeners = options.maxListeners;
  if (
    maxListeners !== undefined &&
    (!Number.isSafeInteger(maxListeners) ||
      maxListeners < 1 ||
      maxListeners > DEFAULT_MAX_LISTENERS)
  ) {
    throw new SolidAdapterException(
      adapterError(
        "solid-adapter-invalid-input",
        "solid.mount.options",
        [`a listener limit between 1 and ${DEFAULT_MAX_LISTENERS}`],
        [String(maxListeners)],
        "provide a bounded listener limit",
        null,
      ),
    );
  }
}

function cloneRootProps(value: SolidProps | undefined): SolidProps {
  return value === undefined ? {} : { ...value };
}

function success<Value>(value: Value): SolidAdapterResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: SolidAdapterError): SolidAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function adapterError(
  code: SolidAdapterErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  cause: unknown,
): SolidAdapterError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    cause: cause === null ? null : causeMetadata(cause),
    redacted: true as const,
  });
}

function causeMetadata(cause: unknown): SolidAdapterError["cause"] {
  if (cause instanceof Error) {
    return Object.freeze({
      kind: "error",
      name: cause.name,
      messageLength: cause.message.length,
      redacted: true as const,
    });
  }
  return Object.freeze({
    kind: "unknown",
    name: "unknown",
    messageLength: null,
    redacted: true as const,
  });
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `<${cause.name}>` : `<${typeof cause}>`;
}

function composeMountFailure(
  primary: SolidAdapterError,
  cleanup: SolidAdapterError | null,
): SolidAdapterError {
  if (cleanup === null) return primary;
  return Object.freeze({
    ...primary,
    received: Object.freeze([...primary.received, `cleanup:${cleanup.code}`]),
    remedy: `${primary.remedy}; cleanup also failed: ${cleanup.remedy}`,
  });
}

function renderFailure(operation: string): SolidAdapterError {
  return adapterError(
    "solid-adapter-render-failed",
    operation,
    ["a committed complete scene transaction"],
    ["missing"],
    "mount a supported Solid component and flush its complete scene",
    null,
  );
}

class SolidAdapterException extends Error {
  readonly error: SolidAdapterError;

  constructor(error: SolidAdapterError) {
    super(`${error.code}: ${error.operation}`);
    this.name = "SolidAdapterException";
    this.error = error;
  }
}
