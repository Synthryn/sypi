import {
  createComponentSupervisor,
  type ComponentCloseReceipt,
  type ComponentDispatchInput,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
  type ComponentHostResult,
  type ComponentManifest,
  type ComponentRestartReceipt,
  type ComponentRunner,
  type ComponentStartReceipt,
  type ComponentSupervisor,
  type ComponentSupervisorSnapshot,
  type ComponentTaskReceipt,
  type ComponentTaskSettlementInput,
  type ComponentTurnReceipt,
} from "@sytui/extension-host";
import { adapterFailure, isAbortSignal, success } from "./adapters-internals.ts";
import type { SytuiAdapterResult } from "./adapters.ts";
import type { SytuiError } from "./errors.ts";

/** Inputs required to admit one caller-owned extension instance. */
export interface SytuiExtensionAdapterOptions {
  /** Closed manifest and host policy values are validated before startup. */
  readonly manifest: unknown;
  readonly policy: unknown;
  /** The isolated runner and execution budget gate remain application-owned. */
  readonly runner: ComponentRunner;
  readonly executionGate: ComponentExecutionGate;
  /** Optional compatibility witness for staged host migrations. */
  readonly admission?: ComponentHostAdmissionOptions;
  /** Aborting the owner signal closes the extension and prevents late calls. */
  readonly signal?: AbortSignal;
}

/**
 * Public extension lifecycle bridge used by SyPi-owned registration adapters.
 * Admission, compatibility, capability, protocol, and resource refusals are
 * returned as redacted results before extension code is started.
 */
export interface SytuiExtensionAdapter {
  readonly snapshot: ComponentSupervisorSnapshot;
  start(): Promise<SytuiAdapterResult<ComponentStartReceipt>>;
  dispatch(input: ComponentDispatchInput): Promise<SytuiAdapterResult<ComponentTurnReceipt>>;
  completeTask(input: ComponentTaskSettlementInput): SytuiAdapterResult<ComponentTaskReceipt>;
  cancelTask(input: ComponentTaskSettlementInput): SytuiAdapterResult<ComponentTaskReceipt>;
  restart(): Promise<SytuiAdapterResult<ComponentRestartReceipt>>;
  close(): Promise<SytuiAdapterResult<ComponentCloseReceipt>>;
  /** Begin asynchronous teardown without allowing new lifecycle calls. */
  dispose(): void;
}

/**
 * Admit one isolated extension through the supervised host boundary.
 *
 * This adapter does not import, execute, or grant authority to extension code
 * itself. The caller supplies the isolated runner and bounded execution gate;
 * the host validates the manifest, compatibility range, capabilities, and
 * lifecycle protocol before invoking either one.
 */
export function createSytuiExtensionAdapter(
  options: SytuiExtensionAdapterOptions,
): SytuiAdapterResult<SytuiExtensionAdapter> {
  try {
    if (!isExtensionOptions(options)) {
      return adapterFailure(
        "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID",
        "sytui extension adapter options are malformed",
        "provide a closed manifest, policy, isolated runner, and execution gate",
      );
    }
    const supervisor = createComponentSupervisor(
      options.manifest,
      options.policy,
      options.runner,
      options.executionGate,
      options.admission,
    );
    if (!supervisor.ok) return mapFailure(supervisor);
    return success(createAdapter(supervisor.value, options.signal));
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID",
      "sytui extension adapter options are malformed",
      "provide a closed manifest, policy, isolated runner, and execution gate",
      cause,
    );
  }
}

function createAdapter(
  supervisor: ComponentSupervisor,
  signal: AbortSignal | undefined,
): SytuiExtensionAdapter {
  let disposed = false;
  let closePromise: Promise<SytuiAdapterResult<ComponentCloseReceipt>> | null = null;
  let detachSignal: (() => void) | undefined;

  const adapter: SytuiExtensionAdapter = {
    get snapshot(): ComponentSupervisorSnapshot {
      return supervisor.snapshot;
    },
    start: (): Promise<SytuiAdapterResult<ComponentStartReceipt>> =>
      invoke("start", () => supervisor.start()),
    dispatch: (input: ComponentDispatchInput): Promise<SytuiAdapterResult<ComponentTurnReceipt>> =>
      invoke("dispatch", () => supervisor.dispatch(input)),
    completeTask: (
      input: ComponentTaskSettlementInput,
    ): SytuiAdapterResult<ComponentTaskReceipt> =>
      disposed ? closedFailure() : mapResult(supervisor.completeTask(input), "completeTask"),
    cancelTask: (input: ComponentTaskSettlementInput): SytuiAdapterResult<ComponentTaskReceipt> =>
      disposed ? closedFailure() : mapResult(supervisor.cancelTask(input), "cancelTask"),
    restart: (): Promise<SytuiAdapterResult<ComponentRestartReceipt>> =>
      invoke("restart", () => supervisor.restart()),
    close: (): Promise<SytuiAdapterResult<ComponentCloseReceipt>> => close(),
    dispose: (): void => {
      void close();
    },
  };

  if (signal !== undefined) {
    if (signal.aborted) {
      void close();
    } else {
      const abort = (): void => {
        void close();
      };
      signal.addEventListener("abort", abort, { once: true });
      detachSignal = (): void => signal.removeEventListener("abort", abort);
    }
  }
  return Object.freeze(adapter);

  function close(): Promise<SytuiAdapterResult<ComponentCloseReceipt>> {
    if (closePromise !== null) return closePromise;
    disposed = true;
    detachSignal?.();
    detachSignal = undefined;
    closePromise = invoke("close", () => supervisor.close());
    return closePromise;
  }

  function invoke<Value>(
    operation: string,
    action: () => Promise<ComponentHostResult<Value>>,
  ): Promise<SytuiAdapterResult<Value>> {
    if (disposed && operation !== "close") return Promise.resolve(closedFailure());
    return Promise.resolve()
      .then(action)
      .then(
        (result) => mapResult(result, operation),
        (cause: unknown) =>
          adapterFailure(
            "SYTUI_EXTENSION_BRIDGE_FAILED",
            "sytui extension bridge failed",
            "repair the isolated extension host and retry",
            cause,
          ),
      );
  }
}

function mapResult<Value>(
  result: ComponentHostResult<Value>,
  operation: string,
): SytuiAdapterResult<Value> {
  if (result.ok) return success(result.value);
  return adapterFailure(
    result.error.code,
    `sytui extension ${operation} was refused`,
    result.error.remedy,
  );
}

function mapFailure<Value>(result: ComponentHostResult<Value>): SytuiAdapterResult<Value> {
  if (result.ok) return success(result.value);
  return adapterFailure(
    result.error.code,
    "sytui extension admission was refused",
    result.error.remedy,
  );
}

function closedFailure<Value = never>(): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_EXTENSION_ADAPTER_CLOSED",
    "sytui extension adapter is closed",
    "create a fresh extension adapter before dispatching another operation",
  );
}

function isExtensionOptions(value: unknown): value is SytuiExtensionAdapterOptions {
  if (!isRecord(value)) return false;
  if (!isRecord(value.runner) || !isRecord(value.executionGate)) return false;
  if (
    typeof value.runner.start !== "function" ||
    typeof value.runner.turn !== "function" ||
    typeof value.runner.stop !== "function" ||
    typeof value.runner.forceDispose !== "function" ||
    typeof value.executionGate.run !== "function"
  ) {
    return false;
  }
  return value.signal === undefined || isAbortSignal(value.signal);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export type {
  ComponentCloseReceipt,
  ComponentDispatchInput,
  ComponentExecutionGate,
  ComponentHostAdmissionOptions,
  ComponentManifest,
  ComponentRestartReceipt,
  ComponentRunner,
  ComponentStartReceipt,
  ComponentSupervisorSnapshot,
  ComponentTaskReceipt,
  ComponentTaskSettlementInput,
  ComponentTurnReceipt,
};

export type SytuiExtensionError = SytuiError;
