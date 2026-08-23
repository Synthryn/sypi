import { nextTick, type App, type Component } from "@vue/runtime-core";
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
import type { UIElement } from "@sytui/jsx";
import { deriveSceneArtifacts } from "./artifacts.ts";
import { createVueHostRenderer, type VueHostElement } from "./renderer.ts";
import { projectElement, normalizeProjectedScene, type SceneProjectionOptions } from "./scene.ts";

const DEFAULT_MAX_LISTENERS = 1_024;
const MAX_TRACE_RECORDS = 4_096;

export interface VueViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface VueMountOptions {
  readonly inputSelection?: InputCursorSelection | null;
  readonly sessionGeneration?: bigint;
  readonly styleEnvironment?: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly viewport?: VueViewport;
  readonly focusedNodeId?: bigint | null;
  readonly rootProps?: Readonly<Record<string, unknown>>;
  readonly maxListeners?: number;
  readonly projectScene?: VueSceneProjector;
}

export interface VueSceneProjectionOptions extends SceneProjectionOptions {
  readonly inputSelection?: InputCursorSelection | null;
  readonly styleEnvironment?: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
}

export type VueSceneProjector = (
  element: UIElement,
  options: VueSceneProjectionOptions,
) => ContractResult<SceneSnapshot>;

export interface VueSceneTransaction {
  readonly element: UIElement;
  readonly normalized: NormalizedScene;
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

export type VueLifecyclePhase = "commit" | "dispose" | "error" | "mount";

export interface VueLifecycleTrace {
  readonly sequence: bigint;
  readonly phase: VueLifecyclePhase;
  readonly revision: bigint | null;
  readonly outcome: "completed" | "failed";
  readonly errorCode: string | null;
}

export type VueAdapterErrorCode =
  | "vue-adapter-disposed"
  | "vue-adapter-invalid-input"
  | "vue-adapter-listener-failed"
  | "vue-adapter-project-failed"
  | "vue-adapter-render-failed";

export interface VueAdapterError {
  readonly code: VueAdapterErrorCode;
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

export type VueAdapterResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: VueAdapterError }>;

export interface VueMountSnapshot {
  readonly status: "active" | "disposed" | "failed";
  readonly revision: bigint;
  readonly transaction: VueSceneTransaction | null;
  readonly error: VueAdapterError | null;
}

export interface VueMountedApp {
  readonly snapshot: VueMountSnapshot;
  readonly transaction: VueSceneTransaction | null;
  subscribe(listener: (snapshot: VueMountSnapshot) => void): () => void;
  flush(): Promise<VueAdapterResult<VueSceneTransaction>>;
  dispose(): VueAdapterResult<null>;
  drainLifecycleTrace(): readonly VueLifecycleTrace[];
}

export function tryMountVue(
  component: Component,
  options: VueMountOptions = {},
): VueAdapterResult<VueMountedApp> {
  try {
    return success(new VueMount(component, options));
  } catch (cause: unknown) {
    if (cause instanceof VueAdapterException) return failure(cause.error);
    return failure(
      adapterError(
        "vue-adapter-render-failed",
        "vue.mount",
        ["a Vue component that renders supported terminal primitives"],
        [describeCause(cause)],
        "repair the component or use a supported terminal primitive tree",
        cause,
      ),
    );
  }
}

export function mountVue(component: Component, options: VueMountOptions = {}): VueMountedApp {
  const result = tryMountVue(component, options);
  if (!result.ok) throw new VueAdapterException(result.error);
  return result.value;
}

export { projectElement } from "./scene.ts";
export { normalizeProjectedScene } from "./scene.ts";
export type { SceneProjectionOptions } from "./scene.ts";
export { deriveSceneArtifacts } from "./artifacts.ts";

class VueMount implements VueMountedApp {
  readonly #component: Component;
  readonly #options: Required<
    Pick<VueMountOptions, "sessionGeneration" | "viewport" | "focusedNodeId">
  > &
    VueMountOptions;
  readonly #renderer: ReturnType<typeof createVueHostRenderer>;
  readonly #root: VueHostElement;
  readonly #app: App;
  readonly #listeners: Array<(snapshot: VueMountSnapshot) => void> = [];
  readonly #trace: VueLifecycleTrace[] = [];
  #snapshot: VueMountSnapshot = Object.freeze({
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
  #error: VueAdapterError | null = null;

  constructor(component: Component, options: VueMountOptions) {
    if (component === null || (typeof component !== "object" && typeof component !== "function")) {
      throw new VueAdapterException(
        adapterError(
          "vue-adapter-invalid-input",
          "vue.mount",
          ["a Vue component definition"],
          [typeof component],
          "pass a component accepted by Vue's documented createApp API",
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
    this.#renderer = createVueHostRenderer(() => this.markDirty());
    this.#root = this.#renderer.createRoot();
    this.#app = this.#renderer.createApp(this.#component, cloneRootProps(options.rootProps));
    this.#app.config.errorHandler = (error: unknown, instance, info: string) => {
      void instance;
      this.captureError("vue.error", error, info);
    };
    try {
      this.#app.mount(this.#root);
      if (this.#error !== null) {
        const error = this.#error;
        this.#phase = "failed";
        this.#snapshot = this.makeSnapshot(0n, null, error);
        this.record("mount", 0n, "failed", error.code);
        const cleanupError = this.cleanup("vue.mount.cleanup");
        throw new VueAdapterException(composeMountFailure(error, cleanupError));
      }
      this.#phase = "active";
      this.record("mount", 0n, "completed", null);
      const committed = this.commit();
      if (!committed.ok) {
        const cleanupError = this.cleanup("vue.mount.cleanup");
        throw new VueAdapterException(composeMountFailure(committed.error, cleanupError));
      }
    } catch (cause: unknown) {
      if (cause instanceof VueAdapterException) throw cause;
      const error =
        this.#error ??
        adapterError(
          "vue-adapter-render-failed",
          "vue.mount",
          ["a Vue component that mounts without throwing"],
          [describeCause(cause)],
          "repair the component or use a supported terminal primitive tree",
          cause,
        );
      this.#error = error;
      this.#phase = "failed";
      this.#snapshot = this.makeSnapshot(0n, null, error);
      this.record("mount", 0n, "failed", error.code);
      const cleanupError = this.cleanup("vue.mount.cleanup");
      throw new VueAdapterException(composeMountFailure(error, cleanupError));
    }
  }

  get snapshot(): VueMountSnapshot {
    return this.#snapshot;
  }

  get transaction(): VueSceneTransaction | null {
    return this.#snapshot.transaction;
  }

  subscribe(listener: (snapshot: VueMountSnapshot) => void): () => void {
    if (this.#phase === "disposed") return () => undefined;
    const maxListeners = this.#options.maxListeners ?? DEFAULT_MAX_LISTENERS;
    if (this.#listeners.length >= maxListeners) {
      throw new VueAdapterException(
        adapterError(
          "vue-adapter-invalid-input",
          "vue.subscribe",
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

  async flush(): Promise<VueAdapterResult<VueSceneTransaction>> {
    if (this.#phase === "disposed") return failure(this.disposedError("vue.flush"));
    await nextTick();
    await nextTick();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    if (this.#phase === "failed") return failure(this.#error ?? renderFailure("vue.flush"));
    if (this.#dirty) {
      const committed = this.commit();
      if (!committed.ok) return committed;
    }
    const transaction = this.#snapshot.transaction;
    return transaction === null ? failure(renderFailure("vue.flush")) : success(transaction);
  }

  dispose(): VueAdapterResult<null> {
    if (this.#phase === "disposed") return success(null);
    this.#phase = "disposed";
    this.#scheduled = false;
    const error = this.cleanup("vue.dispose") ?? this.#error;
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

  drainLifecycleTrace(): readonly VueLifecycleTrace[] {
    const trace = Object.freeze([...this.#trace]);
    this.#trace.length = 0;
    return trace;
  }

  private markDirty(): void {
    if (this.#phase !== "active") return;
    this.#dirty = true;
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.#phase !== "active" || !this.#dirty) return;
      const result = this.commit();
      if (!result.ok) this.#error = result.error;
    });
  }

  private cleanup(operation: string): VueAdapterError | null {
    let cleanupError: VueAdapterError | null = null;
    try {
      this.#app.unmount();
    } catch (cause: unknown) {
      cleanupError = adapterError(
        "vue-adapter-render-failed",
        operation,
        ["a Vue app that unmounts with bounded cleanup"],
        [describeCause(cause)],
        "repair the component cleanup before mounting it again",
        cause,
      );
    } finally {
      this.#renderer.clear(this.#root);
      this.#listeners.length = 0;
    }
    return cleanupError;
  }

  private commit(): VueAdapterResult<VueSceneTransaction> {
    if (this.#phase !== "active") return failure(this.disposedError("vue.commit"));
    this.#dirty = false;
    const previousSnapshot = this.#snapshot;
    const revision = this.#nextRevision;
    const baseRevision =
      this.#snapshot?.transaction?.scene.revision === undefined
        ? null
        : BigInt(this.#snapshot.transaction.scene.revision);
    try {
      const element = this.#renderer.toElement(this.#root);
      const projection = (this.#options.projectScene ?? projectElement)(element, {
        sessionGeneration: this.#options.sessionGeneration,
        revision,
        baseRevision,
        viewport: this.#options.viewport,
        inputSelection: this.#options.inputSelection,
        styleEnvironment: this.#options.styleEnvironment,
        theme: this.#options.theme,
        themeProfileHash: this.#options.themeProfileHash,
        unicodeProfile: this.#options.unicodeProfile,
      });
      if (!projection.ok) return this.projectFailure(projection.error, revision);
      const normalized = normalizeProjectedScene(projection.value);
      if (!normalized.ok) return this.projectFailure(normalized.error, revision);
      const artifacts = deriveSceneArtifacts(projection.value, {
        focusedNodeId: this.#options.focusedNodeId,
        inputSelection: this.#options.inputSelection,
        viewport: this.#options.viewport,
        styleEnvironment: this.#options.styleEnvironment,
        theme: this.#options.theme,
        themeProfileHash: this.#options.themeProfileHash,
        unicodeProfile: this.#options.unicodeProfile,
      });
      if (!artifacts.ok) return this.projectFailure(artifacts.error, revision);
      const transaction = Object.freeze({
        element,
        normalized: normalized.value,
        scene: projection.value,
        accessibility: artifacts.value.accessibility,
        cellFrame: artifacts.value.cellFrame,
        interaction: artifacts.value.interaction,
      });
      this.#nextRevision += 1n;
      this.#snapshot = this.makeSnapshot(revision, transaction, null);
      this.record("commit", revision, "completed", null);
      this.notify();
      return success(transaction);
    } catch (cause: unknown) {
      const error = adapterError(
        "vue-adapter-project-failed",
        "vue.commit",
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

  private projectFailure(error: ContractError, revision: bigint): VueAdapterResult<never> {
    const adapter = adapterError(
      "vue-adapter-project-failed",
      "vue.commit",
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

  private captureError(operation: string, cause: unknown, info: string): void {
    const error = adapterError(
      "vue-adapter-render-failed",
      operation,
      ["a Vue component without an uncaught render, effect, or lifecycle error"],
      [info],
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

  private notify(): void {
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        const error = adapterError(
          "vue-adapter-listener-failed",
          "vue.notify",
          ["a non-throwing Vue adapter subscriber"],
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
    transaction: VueSceneTransaction | null,
    error: VueAdapterError | null,
  ): VueMountSnapshot {
    return Object.freeze({
      status: this.#phase === "disposed" ? "disposed" : error === null ? "active" : "failed",
      revision,
      transaction,
      error,
    });
  }

  private disposedError(operation: string): VueAdapterError {
    return adapterError(
      "vue-adapter-disposed",
      operation,
      ["an active Vue adapter mount"],
      ["disposed"],
      "create a fresh Vue adapter mount",
      null,
    );
  }

  private record(
    phase: VueLifecyclePhase,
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

function validateMountOptions(options: VueMountOptions): void {
  if (options.projectScene !== undefined && typeof options.projectScene !== "function") {
    throw new VueAdapterException(
      adapterError(
        "vue-adapter-invalid-input",
        "vue.mount.options",
        ["a scene projector function"],
        [typeof options.projectScene],
        "provide a scene projector function or omit it to use the canonical renderer",
        null,
      ),
    );
  }
  if (options.sessionGeneration === undefined || options.sessionGeneration < 0n) {
    throw new VueAdapterException(
      adapterError(
        "vue-adapter-invalid-input",
        "vue.mount.options",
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
    throw new VueAdapterException(
      adapterError(
        "vue-adapter-invalid-input",
        "vue.mount.options",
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
    throw new VueAdapterException(
      adapterError(
        "vue-adapter-invalid-input",
        "vue.mount.options",
        [`a listener limit between 1 and ${DEFAULT_MAX_LISTENERS}`],
        [String(maxListeners)],
        "provide a bounded listener limit",
        null,
      ),
    );
  }
}

function cloneRootProps(
  value: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
  return value === undefined ? undefined : { ...value };
}

function success<Value>(value: Value): VueAdapterResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: VueAdapterError): VueAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function adapterError(
  code: VueAdapterErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  cause: unknown,
): VueAdapterError {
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

function causeMetadata(cause: unknown): VueAdapterError["cause"] {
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

function renderFailure(operation: string): VueAdapterError {
  return adapterError(
    "vue-adapter-render-failed",
    operation,
    ["a committed complete scene transaction"],
    ["missing"],
    "mount a supported Vue component and flush its complete scene",
    null,
  );
}

function composeMountFailure(
  primary: VueAdapterError,
  cleanup: VueAdapterError | null,
): VueAdapterError {
  if (cleanup === null) return primary;
  return Object.freeze({
    ...primary,
    received: Object.freeze([...primary.received, `cleanup:${cleanup.code}`]),
    remedy: `${primary.remedy}; cleanup also failed: ${cleanup.remedy}`,
  });
}

class VueAdapterException extends Error {
  readonly error: VueAdapterError;

  constructor(error: VueAdapterError) {
    super(`${error.code}: ${error.operation}`);
    this.name = "VueAdapterException";
    this.error = error;
  }
}
