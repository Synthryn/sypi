import { AsyncLocalStorage } from "node:async_hooks";
import { describeCause, isTerminalAppRenderOutput } from "./app-support.ts";
import { encodeTerminalTransaction, type EncoderProfile } from "./encoder.ts";
import type {
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostWriteReceipt,
  NodeTerminalHost,
} from "./host-node.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionArtifactPreparation,
  InputInteractionHost,
  InputInteractionHostSnapshot,
  InputInteractionPublicationLease,
  InputInteractionReceipt,
} from "./interaction-host.ts";
import type { CellFrame, ResourceProfile, TerminalTransaction } from "@sytui/spec";
import type { InputParserEvent } from "./index.ts";
import { getInteractionHandlerCause, rejectInteractionOnAbort } from "./interaction-handlers.ts";
import {
  normalizeTerminalResourceProfile,
  type TerminalResourceProfile,
} from "./resource-profile.ts";

export type TerminalAppRenderReason = "initial" | "input" | "refresh";

export interface TerminalAppRenderContext {
  readonly events: readonly InputInteractionReceipt[];
  readonly interaction: InputInteractionHostSnapshot;
  readonly previousFrame: CellFrame | null;
  readonly reason: TerminalAppRenderReason;
  /** Aborts when the app begins teardown; renderers may use it for cooperative cancellation. */
  readonly signal?: AbortSignal;
}

export interface TerminalAppRenderOutput {
  readonly artifacts?: InputInteractionArtifactSnapshot;
  readonly frame: CellFrame;
  /** Permit a frame-only update only when the published artifact identity is unchanged. */
  readonly reuseArtifacts?: true;
  /** Runs only after the frame write and interaction publication both succeed. */
  readonly onCommit?: () => void;
}

export type TerminalAppRenderResult = CellFrame | TerminalAppRenderOutput;

export interface TerminalAppOptions {
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly profile: EncoderProfile;
  readonly render: (
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
  readonly resourceProfile: TerminalResourceProfile;
}

export interface TerminalAppRequestRenderOptions {
  /**
   * Resolve the caller after recording a repaint requested from an active
   * input handler. The frame still commits after that handler returns.
   */
  readonly settleDuringInput?: "acknowledge";
}

export type TerminalAppState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface TerminalAppSnapshot {
  readonly frameId: string | null;
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly state: TerminalAppState;
}

export interface TerminalAppStepReceipt {
  readonly events: readonly InputInteractionReceipt[];
  readonly input: NodeHostReadReceipt;
  readonly output: NodeHostWriteReceipt | null;
  readonly outcome: "eof" | "events" | "unavailable";
}

export interface TerminalAppRunReceipt {
  readonly close: NodeHostCloseReport;
  readonly error: NodeHostReadReceipt["error"];
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly outcome: "closed" | "eof" | "unavailable";
  readonly steps: number;
}

interface DeferredInputRender {
  readonly promise: Promise<NodeHostWriteReceipt>;
  readonly resolve: (receipt: NodeHostWriteReceipt | PromiseLike<NodeHostWriteReceipt>) => void;
  readonly reject: (cause?: unknown) => void;
}

class DeferredInputRenderState implements DeferredInputRender {
  readonly promise: Promise<NodeHostWriteReceipt>;
  resolve: DeferredInputRender["resolve"] = () => undefined;
  reject: DeferredInputRender["reject"] = () => undefined;

  constructor() {
    this.promise = new Promise<NodeHostWriteReceipt>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

const APP_ERROR_CAUSES = new WeakMap<TerminalAppError, unknown>();
const OWNED_TERMINAL_APP_ERRORS = new WeakSet<object>();
const LIFECYCLE_CANCELLATIONS = new WeakSet<TerminalAppError>();
const REQUESTED_CLOSE_CANCELLATIONS = new WeakSet<TerminalAppError>();

export type TerminalAppErrorCode =
  | "SYTUI_APP_ENCODE_FAILURE"
  | "SYTUI_APP_ARTIFACT_FAILURE"
  | "SYTUI_APP_INPUT_FAILURE"
  | "SYTUI_APP_INVALID_STATE"
  | "SYTUI_APP_RENDER_FAILURE"
  | "SYTUI_APP_WRITE_FAILURE";

export class TerminalAppError extends Error {
  readonly code: TerminalAppErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: TerminalAppErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "TerminalAppError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
    OWNED_TERMINAL_APP_ERRORS.add(this);
  }
}

/** Identify errors constructed by this host module, not prototype lookalikes. */
export function isOwnedTerminalAppError(value: unknown): value is TerminalAppError {
  return typeof value === "object" && value !== null && OWNED_TERMINAL_APP_ERRORS.has(value);
}

export class TerminalApp {
  readonly #host: NodeTerminalHost;
  readonly #interaction: InputInteractionHost;
  readonly #profile: EncoderProfile;
  readonly #render: TerminalAppOptions["render"];
  readonly #resourceProfile: ResourceProfile;
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #closeReason: "automatic" | "requested" | null = null;
  #frame: CellFrame | null = null;
  #sessionGeneration: string | null = null;
  #framesWritten = 0;
  #inputEvents = 0;
  #requestRenderOperation: Promise<NodeHostWriteReceipt> | null = null;
  #requestRenderRerun = false;
  #renderTail: Promise<void> = Promise.resolve();
  #runOperation: Promise<TerminalAppRunReceipt> | null = null;
  #startOperation: Promise<TerminalAppSnapshot> | null = null;
  #failure: TerminalAppError | null = null;
  #deferredInputRender: DeferredInputRender | null = null;
  readonly #inputDispatchContext = new AsyncLocalStorage<symbol>();
  readonly #inputDispatchToken = Symbol("sytui-terminal-app-input-dispatch");
  #inputDispatching = false;
  #lifecycleAbort = new AbortController();
  #lifecycleGeneration = 0;
  #stepTail: Promise<void> = Promise.resolve();
  #state: TerminalAppState = "new";
  #transactionNumber = 0;

  constructor(options: TerminalAppOptions) {
    this.#host = options.host;
    this.#interaction = options.interaction;
    this.#profile = options.profile;
    this.#render = options.render;
    this.#resourceProfile = normalizeTerminalResourceProfile(options.resourceProfile);
  }

  get snapshot(): TerminalAppSnapshot {
    return Object.freeze({
      frameId: this.#frame?.frameId ?? null,
      framesWritten: this.#framesWritten,
      inputEvents: this.#inputEvents,
      state: this.#state,
    });
  }

  isInputHandlerContext(): boolean {
    return this.#inputDispatchContext.getStore() === this.#inputDispatchToken;
  }

  async whenIdle(): Promise<void> {
    const deferredInputRender = this.#deferredInputRender;
    return deferredInputRender === null
      ? this.#renderTail
      : Promise.all([deferredInputRender.promise, this.#renderTail]).then(() => undefined);
  }

  start(): Promise<TerminalAppSnapshot> {
    if (this.#state === "active") return Promise.resolve(this.snapshot);
    if (this.#state === "opening" && this.#startOperation !== null) return this.#startOperation;
    if (this.#state !== "new") {
      return Promise.reject(this.invalidState("start", this.#state));
    }
    const lifecycleGeneration = this.#lifecycleGeneration;
    this.#state = "opening";
    const operation = this.startExclusive(lifecycleGeneration);
    let tracked: Promise<TerminalAppSnapshot>;
    tracked = operation.then(
      (snapshot) => {
        if (this.#startOperation === tracked) this.#startOperation = null;
        return snapshot;
      },
      (cause: unknown) => {
        if (this.#startOperation === tracked) this.#startOperation = null;
        throw cause;
      },
    );
    this.#startOperation = tracked;
    return tracked;
  }

  private async startExclusive(lifecycleGeneration: number): Promise<TerminalAppSnapshot> {
    try {
      const host = await this.#host.open();
      this.assertLifecycle(lifecycleGeneration, "start");
      if (host.acceptedRoute === null) {
        throw new TerminalAppError(
          "SYTUI_APP_INVALID_STATE",
          "an opened host with an accepted route",
          "missing accepted terminal route",
          "open the host from one validated terminal route",
        );
      }
      await this.enqueueRender(() => {
        this.assertLifecycle(lifecycleGeneration, "start");
        return this.renderFrame("initial", [], lifecycleGeneration);
      });
      this.assertLifecycle(lifecycleGeneration, "start");
      this.#state = "active";
      return this.snapshot;
    } catch (cause: unknown) {
      if (this.#state === "opening" && this.#lifecycleGeneration === lifecycleGeneration) {
        this.#state = "failed";
      }
      await this.closeAutomatically();
      throw toAppError("start terminal app", cause);
    }
  }

  step(): Promise<TerminalAppStepReceipt> {
    const operation = this.#stepTail.then(() => this.stepOnce());
    this.#stepTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  requestRender(): Promise<NodeHostWriteReceipt>;
  requestRender(options: TerminalAppRequestRenderOptions): Promise<NodeHostWriteReceipt | null>;
  requestRender(options?: TerminalAppRequestRenderOptions): Promise<NodeHostWriteReceipt | null> {
    if (this.#state !== "active") {
      return Promise.reject(this.invalidState("requestRender", this.#state));
    }
    if (this.#inputDispatching) {
      const deferred = this.deferInputRender();
      if (options?.settleDuringInput === "acknowledge") {
        void deferred.catch(() => undefined);
        return Promise.resolve(null);
      }
      return deferred;
    }
    if (this.#requestRenderOperation !== null) {
      this.#requestRenderRerun = true;
      return this.#requestRenderOperation;
    }
    const operation = this.requestRenderSeries();
    let tracked: Promise<NodeHostWriteReceipt>;
    tracked = operation.then(
      (output) => {
        this.#requestRenderRerun = false;
        if (this.#requestRenderOperation === tracked) this.#requestRenderOperation = null;
        return output;
      },
      async (cause: unknown) => {
        this.#requestRenderRerun = false;
        const wasActive = this.#state === "active";
        const requestedClose = this.#closeReason === "requested";
        if (!requestedClose) {
          this.#failure ??= toAppError("refresh terminal app", cause);
          if (wasActive) this.#state = "failed";
        }
        if (this.#requestRenderOperation === tracked) this.#requestRenderOperation = null;
        if (this.#closeOperation === null && this.#state !== "closed") {
          await this.closeAutomatically();
        }
        throw cause;
      },
    );
    this.#requestRenderOperation = tracked;
    return tracked;
  }

  /** Require a complete frame after a synchronous terminal suspend/resume. */
  invalidateForTerminalRecovery(): void {
    this.#frame = null;
  }

  run(): Promise<TerminalAppRunReceipt> {
    if (this.#runOperation !== null) return this.#runOperation;
    const operation = this.runLoop();
    this.#runOperation = operation;
    return operation;
  }

  async close(): Promise<NodeHostCloseReport> {
    return this.closeInternal("requested");
  }

  private closeAutomatically(preserveFailureState = false): Promise<NodeHostCloseReport> {
    return this.closeInternal("automatic", preserveFailureState);
  }

  private closeInternal(
    reason: "automatic" | "requested",
    preserveFailureState = false,
  ): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#lifecycleGeneration += 1;
    this.#closeReason = reason;
    if (!preserveFailureState) this.#state = "closing";
    this.#lifecycleAbort.abort();
    this.rejectDeferredInputRender(this.lifecycleCancellation("requestRender"));
    const interactionClose =
      reason === "requested"
        ? this.#interaction.close()
        : this.#interaction.cancelPendingDispatches();
    // Close the host immediately so pending reads can be cancelled, then wait
    // for the app and interaction queues to settle before reporting teardown
    // complete. Without these joins, a source-triggered repaint or queued
    // input dispatch can outlive the terminal handle and commit after callers
    // have already observed a closed app.
    const hostClose = Promise.resolve().then(() => this.#host.close());
    const operation = Promise.all([
      hostClose,
      interactionClose,
      this.#stepTail.catch(() => undefined),
      this.#renderTail.catch(() => undefined),
    ]).then(([report]) => {
      this.#state = report.outcome === "closed" ? "closed" : "failed";
      return report;
    });
    this.#closeOperation = operation;
    return operation;
  }

  private async runLoop(): Promise<TerminalAppRunReceipt> {
    let outcome: "closed" | "eof" | "unavailable" = "unavailable";
    let error: NodeHostReadReceipt["error"] = null;
    let steps = 0;
    try {
      await this.start();
      while (this.#state === "active") {
        const step = await this.step();
        steps += 1;
        if (this.#failure !== null) throw this.#failure;
        if (step.outcome !== "events") {
          if (step.outcome === "unavailable" && this.#closeReason === "requested") {
            outcome = "closed";
          } else {
            outcome = step.outcome;
            error = step.input.error;
          }
          break;
        }
      }
      const close = await this.closeAutomatically();
      if (this.#failure !== null) throw this.#failure;
      if (this.#closeReason === "requested") {
        outcome = close.outcome === "closed" ? "closed" : "unavailable";
        if (outcome === "unavailable") error = close.issues[0]?.error ?? null;
      }
      return Object.freeze({
        close,
        error,
        framesWritten: this.#framesWritten,
        inputEvents: this.#inputEvents,
        outcome,
        steps,
      });
    } catch (cause: unknown) {
      const close = await this.closeAutomatically();
      if (this.#failure !== null) throw this.#failure;
      if (
        this.#closeReason === "requested" &&
        close.outcome === "closed" &&
        isRequestedCloseCancellation(cause)
      ) {
        return Object.freeze({
          close,
          error: null,
          framesWritten: this.#framesWritten,
          inputEvents: this.#inputEvents,
          outcome: "closed" as const,
          steps,
        });
      }
      throw cause;
    }
  }

  private async stepOnce(): Promise<TerminalAppStepReceipt> {
    try {
      return await this.stepOnceInternal();
    } catch (cause: unknown) {
      if (this.#state === "active") {
        this.#failure ??= toAppError("run terminal app step", cause);
        this.#state = "failed";
        // The step is still unwinding, so closeInternal joins its tail without
        // blocking this rejection. The host is closed immediately and the
        // close report settles after the failed step releases the tail.
        void this.closeAutomatically(true);
      }
      throw cause;
    }
  }

  private async stepOnceInternal(): Promise<TerminalAppStepReceipt> {
    await this.start();
    if (this.#state !== "active") throw this.lifecycleCancellation("step");
    const lifecycleGeneration = this.#lifecycleGeneration;
    const input = await this.#host.read();
    if (input.outcome !== "events") {
      return Object.freeze({
        events: Object.freeze([]),
        input,
        output: null,
        outcome: input.outcome,
      });
    }
    if (this.#state !== "active") {
      this.#inputEvents += input.events.length;
      return Object.freeze({
        events: Object.freeze([]),
        input,
        output: null,
        outcome: "events" as const,
      });
    }
    this.#inputDispatching = true;
    let routed: readonly InputInteractionReceipt[];
    try {
      routed = await this.#inputDispatchContext.run(this.#inputDispatchToken, () =>
        this.routeInput(input.events, lifecycleGeneration),
      );
    } catch (cause: unknown) {
      this.#inputDispatching = false;
      this.rejectDeferredInputRender(cause);
      throw cause;
    }
    this.#inputDispatching = false;
    this.#inputEvents += input.events.length;
    if (routed.some((event) => event.event.type === "resize")) this.#frame = null;
    const deferredInputRender = this.#deferredInputRender;
    const shouldRender = routed.some((result) => result.handled) || deferredInputRender !== null;
    let output: NodeHostWriteReceipt | null = null;
    if (shouldRender) {
      try {
        output = await this.enqueueRender(() => this.renderFrame("input", routed));
      } catch (cause: unknown) {
        this.rejectDeferredInputRender(cause);
        throw cause;
      }
      this.resolveDeferredInputRender(output);
    }
    return Object.freeze({
      events: Object.freeze(routed),
      input,
      output,
      outcome: "events" as const,
    });
  }

  private async requestRenderOnce(): Promise<NodeHostWriteReceipt> {
    if (this.#state !== "active") throw this.lifecycleCancellation("requestRender");
    return this.renderFrame("refresh", []);
  }

  private async requestRenderSeries(): Promise<NodeHostWriteReceipt> {
    let output = await this.enqueueRender(() => this.requestRenderOnce());
    while (this.#requestRenderRerun) {
      this.#requestRenderRerun = false;
      output = await this.enqueueRender(() => this.requestRenderOnce());
    }
    return output;
  }

  /** Serialize frame composition, interaction publication, and terminal writes without holding reads. */
  private enqueueRender<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.#renderTail.then(operation, operation);
    this.#renderTail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private async routeInput(
    events: readonly InputParserEvent[],
    lifecycleGeneration: number,
  ): Promise<readonly InputInteractionReceipt[]> {
    const results = await rejectInteractionOnAbort(
      this.#interaction.dispatchBatchAsync(events),
      this.#lifecycleAbort.signal,
      () => this.lifecycleCancellation("step", lifecycleGeneration),
    );
    const routed: InputInteractionReceipt[] = [];
    for (const result of results) {
      if (!result.ok) {
        const error = new TerminalAppError(
          "SYTUI_APP_INPUT_FAILURE",
          "input events accepted by the interaction host",
          result.error.received[0] ?? result.error.code,
          result.error.remedy,
        );
        const handlerCause = getInteractionHandlerCause(result.error);
        if (handlerCause !== undefined) APP_ERROR_CAUSES.set(error, handlerCause);
        throw error;
      }
      routed.push(result.value);
    }
    return Object.freeze(routed);
  }

  private async renderFrame(
    reason: TerminalAppRenderReason,
    events: readonly InputInteractionReceipt[],
    lifecycleGeneration = this.#lifecycleGeneration,
  ): Promise<NodeHostWriteReceipt> {
    this.assertLifecycle(lifecycleGeneration, this.renderOperation(reason));
    const lease = this.#interaction.acquirePublicationLease();
    if (!lease.ok) {
      throw new TerminalAppError(
        "SYTUI_APP_ARTIFACT_FAILURE",
        "an available interaction publication lease",
        lease.error.received[0] ?? lease.error.code,
        lease.error.remedy,
      );
    }
    const release = (): void => {
      const released = this.#interaction.releasePublicationLease(lease.value);
      if (!released.ok) {
        this.#state = "failed";
        throw new TerminalAppError(
          "SYTUI_APP_ARTIFACT_FAILURE",
          "the active interaction publication lease to be released",
          released.error.received[0] ?? released.error.code,
          released.error.remedy,
        );
      }
    };
    return this.renderFrameWithLease(reason, events, lease.value, lifecycleGeneration).then(
      (output) => {
        release();
        return output;
      },
      (cause: unknown) => {
        release();
        throw cause;
      },
    );
  }

  private async renderFrameWithLease(
    reason: TerminalAppRenderReason,
    events: readonly InputInteractionReceipt[],
    lease: InputInteractionPublicationLease,
    lifecycleGeneration: number,
  ): Promise<NodeHostWriteReceipt> {
    const operation = this.renderOperation(reason);
    const context: TerminalAppRenderContext = {
      events,
      interaction: this.#interaction.snapshot,
      previousFrame: this.#frame,
      reason,
      signal: this.#lifecycleAbort.signal,
    };
    let rendered: TerminalAppRenderResult;
    try {
      rendered = await this.renderWithLifecycleCancellation(context, reason, lifecycleGeneration);
    } catch (cause: unknown) {
      const cancellation = this.renderCancellation(cause, reason, lifecycleGeneration);
      if (cancellation !== null) throw cancellation;
      throw new TerminalAppError(
        "SYTUI_APP_RENDER_FAILURE",
        "a renderer that returns a CellFrame",
        describeCause(cause),
        "repair the renderer before running the terminal app again",
      );
    }
    this.assertLifecycle(lifecycleGeneration, operation);
    const frame = isTerminalAppRenderOutput(rendered) ? rendered.frame : rendered;
    const artifacts = isTerminalAppRenderOutput(rendered) ? rendered.artifacts : undefined;
    const publishedArtifacts = this.#interaction.artifacts;
    const reuseArtifacts = isTerminalAppRenderOutput(rendered) && rendered.reuseArtifacts === true;
    if (publishedArtifacts !== null && artifacts === undefined && !reuseArtifacts) {
      throw new TerminalAppError(
        "SYTUI_APP_ARTIFACT_FAILURE",
        "a complete interaction artifact snapshot or explicit artifact reuse",
        "render omitted interaction artifacts after a complete publication",
        "return artifacts for the new scene or set reuseArtifacts when the scene revision is unchanged",
      );
    }
    if (
      publishedArtifacts !== null &&
      artifacts === undefined &&
      reuseArtifacts &&
      publishedArtifacts.sceneRevision !== frame.sceneRevision
    ) {
      throw new TerminalAppError(
        "SYTUI_APP_ARTIFACT_FAILURE",
        "reused artifacts with the same scene revision as the rendered frame",
        `frame ${frame.sceneRevision}; published artifacts ${publishedArtifacts.sceneRevision}`,
        "return complete artifacts when the scene revision changes",
      );
    }
    if (artifacts !== undefined && artifacts.sceneRevision !== frame.sceneRevision) {
      throw new TerminalAppError(
        "SYTUI_APP_ARTIFACT_FAILURE",
        "artifacts with the same scene revision as the rendered frame",
        `frame ${frame.sceneRevision}; artifacts ${artifacts.sceneRevision}`,
        "derive the frame and interaction artifacts from one scene revision",
      );
    }
    if (
      artifacts !== undefined &&
      this.#sessionGeneration !== null &&
      artifacts.sessionGeneration !== this.#sessionGeneration
    ) {
      throw new TerminalAppError(
        "SYTUI_APP_ARTIFACT_FAILURE",
        "artifacts with the same session generation as the active terminal app",
        `app ${this.#sessionGeneration}; artifacts ${artifacts.sessionGeneration}`,
        "derive the frame and interaction artifacts from one terminal UI session",
      );
    }
    let preparation: InputInteractionArtifactPreparation | null = null;
    if (artifacts !== undefined) {
      const prepared = this.#interaction.prepareArtifacts(artifacts, lease);
      if (!prepared.ok) {
        throw new TerminalAppError(
          "SYTUI_APP_ARTIFACT_FAILURE",
          "a complete interaction artifact snapshot accepted by the host",
          prepared.error.received[0] ?? prepared.error.code,
          prepared.error.remedy,
        );
      }
      preparation = prepared.value;
    }
    const host = this.#host.snapshot;
    const accepted = host.acceptedRoute;
    if (accepted === null) {
      throw new TerminalAppError(
        "SYTUI_APP_INVALID_STATE",
        "an accepted terminal route before rendering",
        "missing accepted terminal route",
        "open the terminal app before rendering a frame",
      );
    }
    const encoded = encodeTerminalTransaction({
      transactionId: this.nextTransactionId(),
      targetFrame: frame,
      baselineFrame: this.#frame,
      routeEvidence: accepted.route,
      capabilitySnapshot: host.capabilities.capabilities,
      resourceProfile: this.#resourceProfile,
      modeEpoch: host.session.mode.epoch,
      profile: this.#profile,
    });
    if (!encoded.ok) {
      throw new TerminalAppError(
        "SYTUI_APP_ENCODE_FAILURE",
        "a frame accepted by the terminal encoder",
        encoded.error.received[0] ?? encoded.error.code,
        encoded.error.remedy,
      );
    }
    this.assertLifecycle(lifecycleGeneration, operation);
    const output = await this.writeFrame(encoded.value);
    this.assertLifecycle(lifecycleGeneration, operation);
    if (output.session.outcome !== "completed") {
      throw new TerminalAppError(
        "SYTUI_APP_WRITE_FAILURE",
        "a completed terminal frame write",
        output.session.outcome,
        "restore terminal output and submit a complete frame",
      );
    }
    if (preparation !== null) {
      const committed = this.#interaction.commitArtifacts(preparation);
      if (!committed.ok) {
        throw new TerminalAppError(
          "SYTUI_APP_ARTIFACT_FAILURE",
          "a complete interaction artifact snapshot accepted by the host",
          committed.error.received[0] ?? committed.error.code,
          committed.error.remedy,
        );
      }
      this.#sessionGeneration = preparation.artifacts.sessionGeneration;
    }
    this.#frame = frame;
    this.#framesWritten += 1;
    if (isTerminalAppRenderOutput(rendered)) {
      try {
        rendered.onCommit?.();
      } catch (cause: unknown) {
        throw new TerminalAppError(
          "SYTUI_APP_RENDER_FAILURE",
          "a render commit callback that completes after publication",
          describeCause(cause),
          "repair the render commit callback before running the terminal app again",
        );
      }
    }
    return output;
  }

  private renderWithLifecycleCancellation(
    context: TerminalAppRenderContext,
    reason: TerminalAppRenderReason,
    lifecycleGeneration: number,
  ): Promise<TerminalAppRenderResult> {
    return rejectInteractionOnAbort(
      Promise.resolve(this.#render(context)),
      this.#lifecycleAbort.signal,
      () => this.lifecycleCancellation(this.renderOperation(reason), lifecycleGeneration),
    );
  }

  private renderCancellation(
    cause: unknown,
    reason: TerminalAppRenderReason,
    lifecycleGeneration: number,
  ): TerminalAppError | null {
    if (isLifecycleCancellation(cause)) return cause;
    if (
      this.#closeReason !== "requested" ||
      this.#state !== "closing" ||
      lifecycleGeneration === this.#lifecycleGeneration
    ) {
      return null;
    }
    return this.lifecycleCancellation(this.renderOperation(reason), lifecycleGeneration);
  }

  private async writeFrame(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    try {
      return await this.#host.write(transaction);
    } catch (cause: unknown) {
      throw new TerminalAppError(
        "SYTUI_APP_WRITE_FAILURE",
        "a terminal host that accepts the encoded transaction",
        describeCause(cause),
        "repair the terminal host transaction boundary before writing again",
      );
    }
  }

  private nextTransactionId(): string {
    this.#transactionNumber += 1;
    return String(this.#transactionNumber);
  }

  private deferInputRender(): Promise<NodeHostWriteReceipt> {
    if (this.#deferredInputRender !== null) return this.#deferredInputRender.promise;
    const deferred = new DeferredInputRenderState();
    this.#deferredInputRender = deferred;
    return deferred.promise;
  }

  private resolveDeferredInputRender(receipt: NodeHostWriteReceipt): void {
    const deferred = this.#deferredInputRender;
    if (deferred === null) return;
    this.#deferredInputRender = null;
    deferred.resolve(receipt);
  }

  private rejectDeferredInputRender(cause: unknown): void {
    const deferred = this.#deferredInputRender;
    if (deferred === null) return;
    this.#deferredInputRender = null;
    deferred.reject(cause);
  }

  private invalidState(operation: string, state: TerminalAppState): TerminalAppError {
    return new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      `a terminal app that can ${operation}`,
      state,
      "create a fresh terminal app after closing or resolving the failed app",
    );
  }

  private lifecycleCancellation(operation: string, lifecycleGeneration?: number): TerminalAppError {
    const error = this.invalidState(operation, this.#state);
    if (
      this.#state === "closing" &&
      (lifecycleGeneration === undefined || lifecycleGeneration !== this.#lifecycleGeneration)
    ) {
      LIFECYCLE_CANCELLATIONS.add(error);
    }
    if (
      this.#closeReason === "requested" &&
      this.#state === "closing" &&
      (lifecycleGeneration === undefined || lifecycleGeneration !== this.#lifecycleGeneration)
    ) {
      REQUESTED_CLOSE_CANCELLATIONS.add(error);
    }
    return error;
  }

  private assertLifecycle(generation: number, operation: string): void {
    if (
      generation === this.#lifecycleGeneration &&
      (this.#state === "opening" || this.#state === "active")
    ) {
      return;
    }
    throw this.lifecycleCancellation(operation);
  }

  private renderOperation(reason: TerminalAppRenderReason): "requestRender" | "start" {
    return reason === "initial" ? "start" : "requestRender";
  }
}

export function createTerminalApp(options: TerminalAppOptions): TerminalApp {
  return new TerminalApp(options);
}

export async function runTerminalApp(options: TerminalAppOptions): Promise<TerminalAppRunReceipt> {
  return createTerminalApp(options).run();
}

function toAppError(operation: string, cause: unknown): TerminalAppError {
  if (cause instanceof TerminalAppError) return cause;
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    `a successful ${operation} operation`,
    describeCause(cause),
    "repair the terminal app boundary and run it again",
  );
}

function isRequestedCloseCancellation(cause: unknown): boolean {
  if (!(cause instanceof TerminalAppError)) return false;
  if (REQUESTED_CLOSE_CANCELLATIONS.has(cause)) return true;
  const nested = APP_ERROR_CAUSES.get(cause);
  return nested !== undefined && isRequestedCloseCancellation(nested);
}

function isLifecycleCancellation(cause: unknown): cause is TerminalAppError {
  return cause instanceof TerminalAppError && LIFECYCLE_CANCELLATIONS.has(cause);
}
