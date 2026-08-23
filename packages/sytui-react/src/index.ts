import type { ReactNode } from "react";
import type {
  AccessibilitySnapshot,
  CellFrame,
  ContractError,
  ContractResult,
  SceneSnapshot,
} from "@sytui/spec";
import type {
  InputCursorSelection,
  SceneRenderInteraction,
  StyleEnvironment,
  StyleTheme,
  UnicodeProfileId,
} from "@sytui/core";
import type { UIElement } from "@sytui/jsx";
import {
  canonicalProjector,
  projectionArtifacts,
  type ReactCanonicalProjection,
} from "./canonical.ts";
import { composeMountFailure } from "./mount-failure.ts";
import { createReactHostRoot, type ReactHostRootController } from "./renderer.ts";

const DEFAULT_MAX_LISTENERS = 1_024;
const MAX_TRACE_RECORDS = 4_096;

export interface ReactViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface ReactProjectionContext {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly baseRevision: bigint | null;
  readonly viewport: ReactViewport;
  readonly styleEnvironment: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly inputSelection?: InputCursorSelection | null;
  readonly focusedNodeId: bigint | null;
}

/** Runtime context changes re-project the committed React tree without remounting it. */
export interface ReactMountContextUpdate {
  readonly inputSelection?: InputCursorSelection | null;
  readonly viewport?: ReactViewport;
  readonly styleEnvironment?: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly focusedNodeId?: bigint | null;
}

export type ReactSceneProjector<Projected> = (
  element: UIElement,
  context: ReactProjectionContext,
) => ContractResult<Projected>;

export interface ReactMountOptions<Projected = ReactCanonicalProjection> {
  readonly project?: ReactSceneProjector<Projected>;
  readonly inputSelection?: InputCursorSelection | null;
  readonly sessionGeneration?: bigint;
  readonly styleEnvironment?: StyleEnvironment;
  readonly theme?: StyleTheme;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly viewport?: ReactViewport;
  readonly focusedNodeId?: bigint | null;
  readonly maxListeners?: number;
}

export interface ReactSceneTransaction<Projected> {
  readonly element: UIElement;
  readonly projected: Projected;
  readonly revision: bigint;
  readonly scene?: SceneSnapshot;
  readonly accessibility?: AccessibilitySnapshot;
  readonly cellFrame?: CellFrame;
  readonly interaction?: SceneRenderInteraction;
}

export type ReactLifecyclePhase = "commit" | "dispose" | "error" | "mount";

export interface ReactLifecycleTrace {
  readonly sequence: bigint;
  readonly phase: ReactLifecyclePhase;
  readonly revision: bigint | null;
  readonly outcome: "completed" | "failed";
  readonly errorCode: ReactAdapterErrorCode | null;
}

export type ReactAdapterErrorCode =
  | "react-adapter-disposed"
  | "react-adapter-invalid-input"
  | "react-adapter-listener-failed"
  | "react-adapter-project-failed"
  | "react-adapter-render-failed";

export interface ReactAdapterError {
  readonly code: ReactAdapterErrorCode;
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

export type ReactAdapterResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ReactAdapterError }>;

export interface ReactMountSnapshot<Projected> {
  readonly status: "active" | "disposed" | "failed";
  readonly revision: bigint;
  readonly transaction: ReactSceneTransaction<Projected> | null;
  readonly error: ReactAdapterError | null;
}

export interface ReactMountedRoot<Projected> {
  readonly snapshot: ReactMountSnapshot<Projected>;
  readonly transaction: ReactSceneTransaction<Projected> | null;
  subscribe(listener: (snapshot: ReactMountSnapshot<Projected>) => void): () => void;
  update(element: ReactNode): ReactAdapterResult<ReactSceneTransaction<Projected>>;
  updateContext(
    context: ReactMountContextUpdate,
  ): ReactAdapterResult<ReactSceneTransaction<Projected>>;
  flush(): ReactAdapterResult<ReactSceneTransaction<Projected>>;
  flushSync(action: () => void): ReactAdapterResult<ReactSceneTransaction<Projected>>;
  dispose(): ReactAdapterResult<null>;
  drainLifecycleTrace(): readonly ReactLifecycleTrace[];
}

export function tryMountReact(
  element: ReactNode,
  options: ReactMountOptions,
): ReactAdapterResult<ReactMountedRoot<ReactCanonicalProjection>>;
export function tryMountReact<Projected>(
  element: ReactNode,
  options: ReactMountOptions<Projected> & { readonly project: ReactSceneProjector<Projected> },
): ReactAdapterResult<ReactMountedRoot<Projected>>;
export function tryMountReact<Projected>(
  element: ReactNode,
  options: ReactMountOptions<Projected>,
): ReactAdapterResult<ReactMountedRoot<Projected> | ReactMountedRoot<ReactCanonicalProjection>> {
  return tryMountReactInternal(element, options);
}

function tryMountReactInternal<Projected>(
  element: ReactNode,
  options: ReactMountOptions<Projected>,
): ReactAdapterResult<ReactMountedRoot<Projected> | ReactMountedRoot<ReactCanonicalProjection>> {
  try {
    const project = options.project;
    if (project === undefined) {
      const { project: _unused, ...canonicalOptions } = options;
      void _unused;
      const mounted = new ReactMount<ReactCanonicalProjection>(
        element,
        canonicalOptions,
        canonicalProjector,
      );
      return success(mounted);
    }
    return success(new ReactMount<Projected>(element, options, project));
  } catch (cause: unknown) {
    if (cause instanceof ReactAdapterException) return failure(cause.error);
    return failure(renderError("react.mount", cause));
  }
}

export function mountReact(
  element: ReactNode,
  options: ReactMountOptions,
): ReactMountedRoot<ReactCanonicalProjection>;
export function mountReact<Projected>(
  element: ReactNode,
  options: ReactMountOptions<Projected> & { readonly project: ReactSceneProjector<Projected> },
): ReactMountedRoot<Projected>;
export function mountReact<Projected>(
  element: ReactNode,
  options: ReactMountOptions<Projected>,
): ReactMountedRoot<Projected> | ReactMountedRoot<ReactCanonicalProjection> {
  const result = tryMountReactInternal(element, options);
  if (!result.ok) throw new ReactAdapterException(result.error);
  return result.value;
}

export { REACT_EXPERIMENT_COMPATIBILITY } from "./compatibility.ts";
export { reactPrimitive, type ReactPrimitiveProps } from "./primitives.ts";
export type { ReactCanonicalProjection } from "./canonical.ts";
export type { ReactPrimitiveHandle, ReactPrimitiveType } from "./renderer.ts";

class ReactMount<Projected> implements ReactMountedRoot<Projected> {
  readonly #options: Required<
    Pick<ReactMountOptions<Projected>, "sessionGeneration" | "viewport" | "focusedNodeId">
  > &
    ReactMountOptions<Projected>;
  readonly #host: ReactHostRootController;
  readonly #project: ReactSceneProjector<Projected>;
  readonly #listeners: Array<(snapshot: ReactMountSnapshot<Projected>) => void> = [];
  readonly #trace: ReactLifecycleTrace[] = [];
  #viewport: ReactViewport;
  #styleEnvironment: StyleEnvironment;
  #theme: StyleTheme | undefined;
  #themeProfileHash: string | undefined;
  #unicodeProfile: UnicodeProfileId | undefined;
  #inputSelection: InputCursorSelection | null | undefined;
  #focusedNodeId: bigint | null;
  #snapshot: ReactMountSnapshot<Projected> = Object.freeze({
    status: "active",
    revision: 0n,
    transaction: null,
    error: null,
  });
  #phase: "active" | "disposing" | "disposed" | "failed" | "mounting" = "mounting";
  #nextRevision = 1n;
  #traceSequence = 0n;
  #error: ReactAdapterError | null = null;
  #pendingCommit = false;
  #publishScheduled = false;

  constructor(
    element: ReactNode,
    options: ReactMountOptions<Projected>,
    project: ReactSceneProjector<Projected>,
  ) {
    this.#options = {
      ...options,
      sessionGeneration: options.sessionGeneration ?? 1n,
      viewport: options.viewport ?? { columns: 80, rows: 24 },
      focusedNodeId: options.focusedNodeId ?? null,
    };
    this.#viewport = this.#options.viewport;
    this.#styleEnvironment = normalizeStyleEnvironment(this.#options.styleEnvironment ?? {});
    this.#theme = this.#options.theme;
    this.#themeProfileHash = this.#options.themeProfileHash;
    this.#unicodeProfile = this.#options.unicodeProfile;
    this.#inputSelection = this.#options.inputSelection;
    this.#focusedNodeId = this.#options.focusedNodeId;
    validateMountOptions(this.#options);
    this.#project = project;
    this.#host = createReactHostRoot(
      () => this.markHostCommit(),
      (error) => this.captureRenderError(error),
    );
    try {
      this.#host.render(element);
      this.publishPendingCommit();
      if (this.#error !== null || this.#snapshot.transaction === null) {
        const error = this.#error ?? renderError("react.mount", null);
        this.#phase = "failed";
        this.#snapshot = this.makeSnapshot(
          this.#snapshot.revision,
          this.#snapshot.transaction,
          error,
        );
        this.#error = error;
        this.#pendingCommit = false;
        this.record("mount", this.#snapshot.revision, "failed", error.code);
        const cleanupError = this.cleanup("react.mount.cleanup");
        throw new ReactAdapterException(composeMountFailure(error, cleanupError));
      }
    } catch (cause: unknown) {
      if (cause instanceof ReactAdapterException) throw cause;
      const error = renderError("react.mount", cause);
      this.#error = error;
      this.#phase = "failed";
      this.#snapshot = this.makeSnapshot(
        this.#snapshot.revision,
        this.#snapshot.transaction,
        error,
      );
      this.#pendingCommit = false;
      this.record("mount", this.#snapshot.revision, "failed", error.code);
      const cleanupError = this.cleanup("react.mount.cleanup");
      throw new ReactAdapterException(composeMountFailure(error, cleanupError));
    }
    this.#phase = "active";
    this.record("mount", this.#snapshot.revision, "completed", null);
  }

  get snapshot(): ReactMountSnapshot<Projected> {
    return this.#snapshot;
  }

  get transaction(): ReactSceneTransaction<Projected> | null {
    return this.#snapshot.transaction;
  }

  subscribe(listener: (snapshot: ReactMountSnapshot<Projected>) => void): () => void {
    if (this.#phase === "disposed") return () => undefined;
    const maxListeners = this.#options.maxListeners ?? DEFAULT_MAX_LISTENERS;
    if (this.#listeners.length >= maxListeners) {
      throw new ReactAdapterException(
        adapterError(
          "react-adapter-invalid-input",
          "react.subscribe",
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

  update(element: ReactNode): ReactAdapterResult<ReactSceneTransaction<Projected>> {
    if (this.#phase === "disposed" || this.#phase === "disposing") {
      return failure(this.disposedError("react.update"));
    }
    if (this.#phase === "failed") return failure(this.#error ?? renderError("react.update", null));
    try {
      this.#host.render(element);
      this.publishPendingCommit();
    } catch (cause: unknown) {
      this.captureRenderError(cause);
    }
    return this.currentTransaction("react.update");
  }

  updateContext(
    context: ReactMountContextUpdate,
  ): ReactAdapterResult<ReactSceneTransaction<Projected>> {
    if (this.#phase === "disposed" || this.#phase === "disposing") {
      return failure(this.disposedError("react.update-context"));
    }
    if (this.#phase === "failed") {
      return failure(this.#error ?? renderError("react.update-context", null));
    }
    try {
      if (!isRecord(context)) throw new ReactAdapterException(invalidContextError(context));
      const update = context as ReactMountContextUpdate;
      const viewport = "viewport" in update ? update.viewport : this.#viewport;
      if (!isValidViewport(viewport)) {
        throw new ReactAdapterException(invalidContextError(viewport));
      }
      const styleEnvironment =
        "styleEnvironment" in update ? update.styleEnvironment : this.#styleEnvironment;
      if (!isValidStyleEnvironment(styleEnvironment)) {
        throw new ReactAdapterException(invalidContextError(styleEnvironment));
      }
      const focusedNodeId =
        "focusedNodeId" in update ? (update.focusedNodeId ?? null) : this.#focusedNodeId;
      if (focusedNodeId !== null && typeof focusedNodeId !== "bigint") {
        throw new ReactAdapterException(invalidContextError(focusedNodeId));
      }
      const theme = "theme" in update ? update.theme : this.#theme;
      const themeProfileHash =
        "themeProfileHash" in update ? update.themeProfileHash : this.#themeProfileHash;
      if (themeProfileHash !== undefined && typeof themeProfileHash !== "string") {
        throw new ReactAdapterException(invalidContextError(themeProfileHash));
      }
      const unicodeProfile =
        "unicodeProfile" in update ? update.unicodeProfile : this.#unicodeProfile;
      const inputSelection =
        "inputSelection" in update ? update.inputSelection : this.#inputSelection;
      this.#viewport = viewport;
      this.#styleEnvironment = normalizeStyleEnvironment(styleEnvironment);
      this.#theme = theme;
      this.#themeProfileHash = themeProfileHash;
      this.#unicodeProfile = unicodeProfile;
      this.#inputSelection = inputSelection;
      this.#focusedNodeId = focusedNodeId;
      this.#pendingCommit = true;
      this.publishPendingCommit();
    } catch (cause: unknown) {
      if (cause instanceof ReactAdapterException) return failure(cause.error);
      this.captureRenderError(cause);
    }
    return this.currentTransaction("react.update-context");
  }

  flush(): ReactAdapterResult<ReactSceneTransaction<Projected>> {
    if (this.#phase === "disposed" || this.#phase === "disposing") {
      return failure(this.disposedError("react.flush"));
    }
    if (this.#phase === "failed") return failure(this.#error ?? renderError("react.flush", null));
    try {
      this.#host.flush();
      this.publishPendingCommit();
    } catch (cause: unknown) {
      this.captureRenderError(cause);
    }
    return this.currentTransaction("react.flush");
  }

  flushSync(action: () => void): ReactAdapterResult<ReactSceneTransaction<Projected>> {
    if (this.#phase === "disposed" || this.#phase === "disposing") {
      return failure(this.disposedError("react.flush-sync"));
    }
    if (this.#phase === "failed") {
      return failure(this.#error ?? renderError("react.flush-sync", null));
    }
    try {
      this.#host.flushSync(action);
      this.publishPendingCommit();
    } catch (cause: unknown) {
      this.captureRenderError(cause);
    }
    return this.currentTransaction("react.flush-sync");
  }

  dispose(): ReactAdapterResult<null> {
    if (this.#phase === "disposed") return success(null);
    const priorError = this.#error;
    this.#phase = "disposing";
    const cleanupError = this.cleanup("react.dispose");
    const error = cleanupError ?? priorError;
    this.#error = error;
    this.#phase = "disposed";
    this.#snapshot = this.makeSnapshot(this.#snapshot.revision, null, error);
    this.record(
      "dispose",
      this.#snapshot.revision,
      error === null ? "completed" : "failed",
      error?.code ?? null,
    );
    return error === null ? success(null) : failure(error);
  }

  drainLifecycleTrace(): readonly ReactLifecycleTrace[] {
    const trace = Object.freeze([...this.#trace]);
    this.#trace.length = 0;
    return trace;
  }

  private markHostCommit(): void {
    if (this.#phase !== "mounting" && this.#phase !== "active") return;
    this.#pendingCommit = true;
    if (this.#publishScheduled) return;
    this.#publishScheduled = true;
    queueMicrotask(() => {
      this.#publishScheduled = false;
      this.publishPendingCommit();
    });
  }

  private cleanup(operation: string): ReactAdapterError | null {
    let cleanupError: ReactAdapterError | null = null;
    try {
      this.#host.unmount();
    } catch (cause: unknown) {
      cleanupError = renderError(operation, cause);
    } finally {
      this.#host.clear();
      this.#listeners.length = 0;
    }
    return cleanupError;
  }

  private publishPendingCommit(): void {
    if (!this.#pendingCommit) return;
    this.#pendingCommit = false;
    if (this.#phase === "disposing" || this.#phase === "disposed" || this.#phase === "failed")
      return;
    const revision = this.#nextRevision;
    const previousSnapshot = this.#snapshot;
    try {
      const element = this.#host.toElement();
      const projected = this.#project(element, {
        sessionGeneration: this.#options.sessionGeneration,
        revision,
        baseRevision:
          previousSnapshot.transaction === null ? null : previousSnapshot.transaction.revision,
        viewport: this.#viewport,
        styleEnvironment: this.#styleEnvironment,
        theme: this.#theme,
        themeProfileHash: this.#themeProfileHash,
        unicodeProfile: this.#unicodeProfile,
        inputSelection: this.#inputSelection,
        focusedNodeId: this.#focusedNodeId,
      });
      if (!projected.ok) {
        this.captureProjectionError(projected.error, revision, previousSnapshot);
        return;
      }
      const projection = projectionArtifacts(projected.value);
      const transaction = Object.freeze({
        element,
        projected: projected.value,
        revision,
        ...projection,
      });
      this.#nextRevision += 1n;
      this.#snapshot = this.makeSnapshot(revision, transaction, null);
      this.record("commit", revision, "completed", null);
      this.notify();
    } catch (cause: unknown) {
      const error = adapterError(
        "react-adapter-project-failed",
        "react.commit",
        ["one complete validated semantic projection"],
        [describeCause(cause)],
        "repair the React primitive tree or semantic projector and mount a fresh adapter",
        cause,
      );
      this.failCommit(error, revision, previousSnapshot);
    }
  }

  private captureProjectionError(
    error: ContractError,
    revision: bigint,
    previousSnapshot: ReactMountSnapshot<Projected>,
  ): void {
    this.failCommit(
      adapterError(
        "react-adapter-project-failed",
        "react.commit",
        ["one complete validated semantic projection"],
        [error.code, ...error.received],
        error.remedy,
        null,
      ),
      revision,
      previousSnapshot,
    );
  }

  private failCommit(
    error: ReactAdapterError,
    revision: bigint,
    previousSnapshot: ReactMountSnapshot<Projected>,
  ): void {
    this.#error = error;
    this.#phase = "failed";
    this.#snapshot = this.makeSnapshot(
      previousSnapshot.revision,
      previousSnapshot.transaction,
      error,
    );
    this.record("commit", revision, "failed", error.code);
    this.notify();
  }

  private captureRenderError(cause: unknown): void {
    const error = renderError("react.render", cause);
    this.#error = error;
    this.#pendingCommit = false;
    if (this.#phase === "disposing" || this.#phase === "disposed") {
      this.record("error", this.#snapshot.revision, "failed", error.code);
      return;
    }
    this.#phase = "failed";
    this.#snapshot = this.makeSnapshot(this.#snapshot.revision, this.#snapshot.transaction, error);
    this.record("error", this.#snapshot.revision, "failed", error.code);
    this.notify();
  }

  private notify(): void {
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        const error = adapterError(
          "react-adapter-listener-failed",
          "react.notify",
          ["a non-throwing React adapter subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before committing another scene",
          cause,
        );
        this.#error = error;
        this.record("error", this.#snapshot.revision, "failed", error.code);
      }
    }
  }

  private currentTransaction(
    operation: string,
  ): ReactAdapterResult<ReactSceneTransaction<Projected>> {
    if (this.#phase === "failed") return failure(this.#error ?? renderError(operation, null));
    const transaction = this.#snapshot.transaction;
    if (transaction === null) return failure(renderError(operation, null));
    return success(transaction);
  }

  private makeSnapshot(
    revision: bigint,
    transaction: ReactSceneTransaction<Projected> | null,
    error: ReactAdapterError | null,
  ): ReactMountSnapshot<Projected> {
    return Object.freeze({
      status: this.#phase === "disposed" ? "disposed" : error === null ? "active" : "failed",
      revision,
      transaction,
      error,
    });
  }

  private disposedError(operation: string): ReactAdapterError {
    return adapterError(
      "react-adapter-disposed",
      operation,
      ["an active React adapter mount"],
      ["disposed"],
      "create a fresh React adapter mount",
      null,
    );
  }

  private record(
    phase: ReactLifecyclePhase,
    revision: bigint | null,
    outcome: "completed" | "failed",
    errorCode: ReactAdapterErrorCode | null,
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

function validateMountOptions<Projected>(options: ReactMountOptions<Projected>): void {
  if (options.project !== undefined && typeof options.project !== "function") {
    throw new ReactAdapterException(
      adapterError(
        "react-adapter-invalid-input",
        "react.mount.options",
        ["a semantic scene projector function"],
        [typeof options.project],
        "provide a semantic projector function or omit it to use the canonical renderer",
        null,
      ),
    );
  }
  if (options.sessionGeneration === undefined || options.sessionGeneration < 0n) {
    throw new ReactAdapterException(
      adapterError(
        "react-adapter-invalid-input",
        "react.mount.options",
        ["a non-negative session generation"],
        [String(options.sessionGeneration)],
        "provide a non-negative session generation",
        null,
      ),
    );
  }
  const viewport = options.viewport;
  if (!isValidViewport(viewport)) {
    throw new ReactAdapterException(
      adapterError(
        "react-adapter-invalid-input",
        "react.mount.options",
        ["a bounded non-negative cell viewport"],
        [JSON.stringify(viewport)],
        "provide viewport dimensions between 0 and 32768",
        null,
      ),
    );
  }
  if (
    options.styleEnvironment !== undefined &&
    !isValidStyleEnvironment(options.styleEnvironment)
  ) {
    throw new ReactAdapterException(
      invalidContextError(options.styleEnvironment, "react.mount.options"),
    );
  }
  if (options.themeProfileHash !== undefined && typeof options.themeProfileHash !== "string") {
    throw new ReactAdapterException(
      invalidContextError(options.themeProfileHash, "react.mount.options"),
    );
  }
  const maxListeners = options.maxListeners;
  if (
    maxListeners !== undefined &&
    (!Number.isSafeInteger(maxListeners) ||
      maxListeners < 1 ||
      maxListeners > DEFAULT_MAX_LISTENERS)
  ) {
    throw new ReactAdapterException(
      adapterError(
        "react-adapter-invalid-input",
        "react.mount.options",
        [`a listener limit between 1 and ${DEFAULT_MAX_LISTENERS}`],
        [String(maxListeners)],
        "provide a bounded listener limit",
        null,
      ),
    );
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidViewport(value: unknown): value is ReactViewport {
  if (!isRecord(value)) return false;
  const columns = value.columns;
  const rows = value.rows;
  if (typeof columns !== "number" || typeof rows !== "number") return false;
  return (
    Number.isSafeInteger(columns) &&
    Number.isSafeInteger(rows) &&
    columns >= 0 &&
    rows >= 0 &&
    columns <= 32_768 &&
    rows <= 32_768
  );
}

function isValidStyleEnvironment(value: unknown): value is StyleEnvironment {
  if (!isRecord(value)) return false;
  const colorScheme = value.colorScheme;
  const colorDepth = value.colorDepth;
  return (
    (colorScheme === undefined || colorScheme === "dark" || colorScheme === "light") &&
    (colorDepth === undefined ||
      colorDepth === "monochrome" ||
      colorDepth === "ansi16" ||
      colorDepth === "ansi256" ||
      colorDepth === "truecolor") &&
    (value.mouse === undefined || typeof value.mouse === "boolean") &&
    (value.reducedMotion === undefined || typeof value.reducedMotion === "boolean") &&
    (value.noColor === undefined || typeof value.noColor === "boolean") &&
    (value.ascii === undefined || typeof value.ascii === "boolean")
  );
}

function normalizeStyleEnvironment(value: StyleEnvironment): StyleEnvironment {
  const normalized: {
    colorScheme?: StyleEnvironment["colorScheme"];
    colorDepth?: StyleEnvironment["colorDepth"];
    mouse?: StyleEnvironment["mouse"];
    reducedMotion?: StyleEnvironment["reducedMotion"];
    noColor?: StyleEnvironment["noColor"];
    ascii?: StyleEnvironment["ascii"];
  } = {};
  if (value.colorScheme !== undefined) normalized.colorScheme = value.colorScheme;
  if (value.colorDepth !== undefined) normalized.colorDepth = value.colorDepth;
  if (value.mouse !== undefined) normalized.mouse = value.mouse;
  if (value.reducedMotion !== undefined) normalized.reducedMotion = value.reducedMotion;
  if (value.noColor !== undefined) normalized.noColor = value.noColor;
  if (value.ascii !== undefined) normalized.ascii = value.ascii;
  return Object.freeze(normalized);
}

function invalidContextError(
  received: unknown,
  operation = "react.update-context",
): ReactAdapterError {
  return adapterError(
    "react-adapter-invalid-input",
    operation,
    ["a bounded viewport, style environment, and an optional bigint focus node ID"],
    [describeContext(received)],
    "provide viewport dimensions between 0 and 32768, a supported style environment, and a bigint focus node ID or null",
    null,
  );
}

function describeContext(value: unknown): string {
  if (isRecord(value)) return `{${Object.keys(value).join(",")}}`;
  return typeof value;
}

function success<Value>(value: Value): ReactAdapterResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: ReactAdapterError): ReactAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function renderError(operation: string, cause: unknown): ReactAdapterError {
  return adapterError(
    "react-adapter-render-failed",
    operation,
    ["a React tree that renders supported SyTUI primitives"],
    [cause === null ? "missing" : describeCause(cause)],
    "repair the React component or use a supported SyTUI primitive tree",
    cause,
  );
}

function adapterError(
  code: ReactAdapterErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  cause: unknown,
): ReactAdapterError {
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

function causeMetadata(cause: unknown): ReactAdapterError["cause"] {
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

class ReactAdapterException extends Error {
  readonly error: ReactAdapterError;

  constructor(error: ReactAdapterError) {
    super(`${error.code}: ${error.operation}`);
    this.name = "ReactAdapterException";
    this.error = error;
  }
}
