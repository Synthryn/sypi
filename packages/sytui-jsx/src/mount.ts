import {
  boundedLimit,
  describeCause,
  failure,
  isFiniteInteger,
  mountError,
  success,
  MAX_MOUNT_LISTENERS,
  MAX_MOUNT_REQUESTS,
  MountInputError,
  UIInputError,
} from "./shared.ts";
import { renderElement, type RenderedElement, type SceneRenderOptions } from "./render.ts";
import type { ContractResult } from "@sytui/spec";
import type {
  AppSource,
  MountError,
  MountListener,
  MountMeasurement,
  MountOptions,
  MountRequest,
  MountResult,
  MountedSnapshot,
  RenderContext,
  UIElement,
} from "./types.ts";

const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });

/** Render options supplied by a mounted app; identity is owned by the mount. */
export type MountedRenderOptions = Omit<
  SceneRenderOptions,
  "baseRevision" | "revision" | "sessionGeneration"
> & {
  readonly baseRevision?: bigint | null;
};

export class NodeHandle<State> {
  readonly #app: MountedApp<State>;
  readonly #nodeId: string;
  readonly #generation: bigint;

  constructor(app: MountedApp<State>, nodeId: string) {
    this.#app = app;
    this.#nodeId = nodeId;
    this.#generation = app.sessionGeneration;
  }

  get nodeId(): string {
    return this.#nodeId;
  }

  focus(): MountResult<null> {
    return this.#app.enqueueHandleRequest(this.#generation, {
      kind: "focus",
      nodeId: this.#nodeId,
      revision: this.#app.revision,
    });
  }

  scrollTo(column: number, row: number): MountResult<null> {
    if (!isFiniteInteger(column) || !isFiniteInteger(row) || column < 0 || row < 0) {
      return failure(
        mountError(
          "mount-invalid-input",
          "handle.scroll",
          ["non-negative integer coordinates"],
          [`${column},${row}`],
          "request scrolling with bounded cell coordinates",
        ),
      );
    }
    return this.#app.enqueueHandleRequest(this.#generation, {
      kind: "scroll",
      nodeId: this.#nodeId,
      column,
      row,
      revision: this.#app.revision,
    });
  }

  measure(): MountResult<MountMeasurement> {
    const queued = this.#app.enqueueHandleRequest(this.#generation, {
      kind: "measure",
      nodeId: this.#nodeId,
      revision: this.#app.revision,
    });
    if (!queued.ok) return queued;
    return success(
      Object.freeze({ nodeId: this.#nodeId, revision: this.#app.revision, bounds: null }),
    );
  }

  command(
    commandId: string,
    args: Readonly<Record<string, boolean | number | string | null>> = {},
  ): MountResult<null> {
    if (!/^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(commandId)) {
      return failure(
        mountError(
          "mount-invalid-input",
          "handle.command",
          ["a bounded command ID"],
          [commandId],
          "send the stable semantic command ID registered by the application",
        ),
      );
    }
    return this.#app.enqueueHandleRequest(this.#generation, {
      kind: "command",
      nodeId: this.#nodeId,
      commandId,
      arguments: Object.freeze({ ...args }),
      revision: this.#app.revision,
    });
  }
}

export class MountedApp<State> {
  readonly #source: AppSource<State>;
  readonly #renderContext: RenderContext;
  readonly #sessionGeneration: bigint;
  readonly #maxRequests: number;
  readonly #listeners: MountListener<State>[] = [];
  readonly #requests: MountRequest[] = [];
  #unsubscribe: (() => void) | null;
  #snapshot: MountedSnapshot<State>;
  #disposed = false;

  constructor(source: AppSource<State>, options: MountOptions = {}) {
    this.#source = source;
    this.#renderContext = Object.freeze({
      viewport: options.viewport ?? DEFAULT_VIEWPORT,
    });
    this.#sessionGeneration = options.sessionGeneration ?? 1n;
    this.#maxRequests = boundedLimit(options.maxRequests ?? MAX_MOUNT_REQUESTS, MAX_MOUNT_REQUESTS);
    const state = source.getSnapshot();
    const element = source.render(state, this.#renderContext);
    this.#snapshot = Object.freeze({
      sessionGeneration: this.#sessionGeneration,
      revision: 1n,
      state,
      element,
      status: "active" as const,
      error: null,
    });
    this.#unsubscribe = source.subscribe(() => {
      this.refresh();
    });
  }

  get sessionGeneration(): bigint {
    return this.#sessionGeneration;
  }

  get revision(): bigint {
    return this.#snapshot.revision;
  }

  get snapshot(): MountedSnapshot<State> {
    return this.#snapshot;
  }

  get element(): UIElement {
    return this.#snapshot.element;
  }

  /**
   * Project the current mounted revision through the canonical renderer.
   * Scene/session identity comes from the mount so a caller cannot render a
   * stale element with an unrelated revision or generation.
   */
  render(options: MountedRenderOptions): ContractResult<RenderedElement> {
    const revision = this.#snapshot.revision;
    const baseRevision =
      options.baseRevision === undefined
        ? revision > 1n
          ? revision - 1n
          : null
        : options.baseRevision;
    return renderElement(this.#snapshot.element, {
      ...options,
      baseRevision,
      revision,
      sessionGeneration: this.#sessionGeneration,
    });
  }

  subscribe(listener: MountListener<State>): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= MAX_MOUNT_LISTENERS) {
      throw new UIInputError(`at most ${MAX_MOUNT_LISTENERS} mount listeners are supported`);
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

  refresh(): MountResult<MountedSnapshot<State>> {
    if (this.#disposed)
      return failure(
        mountError(
          "mount-disposed",
          "mount.refresh",
          ["an active mount"],
          ["disposed"],
          "create a new mount",
        ),
      );
    try {
      const state = this.#source.getSnapshot();
      const element = this.#source.render(state, this.#renderContext);
      this.#snapshot = Object.freeze({
        sessionGeneration: this.#sessionGeneration,
        revision: this.#snapshot.revision + 1n,
        state,
        element,
        status: "active" as const,
        error: null,
      });
      this.notify();
      return success(this.#snapshot);
    } catch (cause: unknown) {
      const error = mountError(
        "mount-source-failed",
        "mount.refresh",
        ["a source that returns a UIElement without throwing"],
        [describeCause(cause)],
        "repair the application source and refresh the mount again",
      );
      this.#snapshot = Object.freeze({ ...this.#snapshot, status: "failed" as const, error });
      this.notify();
      return failure(error);
    }
  }

  handle(nodeId: string): NodeHandle<State> {
    if (nodeId.length === 0 || nodeId.length > 256) {
      throw new UIInputError("node IDs must be non-empty and bounded");
    }
    return new NodeHandle(this, nodeId);
  }

  drainRequests(): readonly MountRequest[] {
    const requests = Object.freeze([...this.#requests]);
    this.#requests.length = 0;
    return requests;
  }

  dispose(): MountResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#listeners.length = 0;
    let sourceError: MountError | null = null;
    try {
      this.#source.dispose();
    } catch (cause: unknown) {
      sourceError = mountError(
        "mount-source-failed",
        "mount.dispose",
        ["a non-throwing source disposer"],
        [describeCause(cause)],
        "repair the source disposer before mounting again",
      );
    }
    this.#snapshot = Object.freeze({
      ...this.#snapshot,
      status: "disposed" as const,
      error: sourceError,
    });
    return sourceError === null ? success(null) : failure(sourceError);
  }

  enqueueHandleRequest(generation: bigint, request: MountRequest): MountResult<null> {
    if (this.#disposed)
      return failure(
        mountError(
          "mount-disposed",
          "mount.request",
          ["an active mount"],
          ["disposed"],
          "create a new mount",
        ),
      );
    if (generation !== this.#sessionGeneration) {
      return failure(
        mountError(
          "mount-invalid-input",
          "mount.request",
          ["the current session generation"],
          [String(generation)],
          "recreate the handle from the active mount",
        ),
      );
    }
    if (request.nodeId.length === 0 || request.nodeId.length > 256) {
      return failure(
        mountError(
          "mount-invalid-input",
          "mount.request",
          ["a non-empty bounded node ID"],
          [request.nodeId],
          "create the handle with the semantic node ID from the admitted tree",
        ),
      );
    }
    if (this.#requests.length >= this.#maxRequests) {
      return failure(
        mountError(
          "mount-limit-exceeded",
          "mount.request",
          [`at most ${this.#maxRequests} pending requests`],
          [String(this.#requests.length + 1)],
          "drain pending requests before enqueueing another",
        ),
      );
    }
    this.#requests.push(Object.freeze(request));
    return success(null);
  }

  private notify(): void {
    for (const listener of this.#listeners) {
      try {
        listener(this.#snapshot);
      } catch (cause: unknown) {
        const error = mountError(
          "mount-listener-failed",
          "mount.notify",
          ["a non-throwing mount subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before refreshing",
        );
        this.#snapshot = Object.freeze({ ...this.#snapshot, error });
      }
    }
  }
}

export function mount<State>(
  source: AppSource<State>,
  options: MountOptions = {},
): MountedApp<State> {
  try {
    return new MountedApp(source, options);
  } catch (cause: unknown) {
    throw new MountInputError(describeCause(cause));
  }
}

export function tryMount<State>(
  source: AppSource<State>,
  options: MountOptions = {},
): MountResult<MountedApp<State>> {
  try {
    return success(new MountedApp(source, options));
  } catch (cause: unknown) {
    return failure(
      mountError(
        "mount-source-failed",
        "mount.create",
        ["a valid app source and bounded mount options"],
        [describeCause(cause)],
        "repair the source or mount options before retrying",
      ),
    );
  }
}
