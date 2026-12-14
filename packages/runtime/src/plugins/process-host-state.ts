import {
  type PluginHostJson,
  type PluginHostLimits,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostEnvelope,
  type PluginHostSuccess,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
} from "../../../protocol/src/plugin-host-contract.ts";
import { PluginHostFramer } from "../../../protocol/src/plugin-host-codec.ts";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginHostStateModel } from "./host-state.ts";
import type { GenerationLease } from "./generations.ts";
import { PluginCallbackGuard } from "./hooks.ts";
import type { AwakeClock } from "./awake-clock.ts";
import type {
  PluginInvocationResult,
  ProcessPluginHostInput,
  HandlerValidators,
} from "./process-host.ts";

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

// The project targets ES2022, which does not expose Promise.withResolvers.
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

/** What the extracted frame, request and observation functions may ask of the host that owns them. */
export interface HostOps {
  fail(error: unknown): void;
  settle(): void;
  write(frame: PluginHostEnvelope, responseMethod?: PluginHostMethod): void;
  retainOccurrence(key: string, id: string, remainingMs: number, subscriptionId?: string): void;
  closeOccurrence(key: string): void;
  closeFinishedOccurrence(key: string): void;
  callback<M extends "plugin.observe" | "plugin.observe.cancel" | "plugin.view.action">(
    method: M,
    params: PluginHostMethodMap[M]["params"],
  ): Promise<PluginHostMethodMap[M]["result"]>;
  observe(
    params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
    admittedConfig?: PluginHostJson,
  ): Promise<PluginHostMethodMap["plugin.observe"]["result"]>;
  cancelObservation(
    observationId: string,
    reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed",
  ): void;
  wake(): Promise<void>;
}

export interface HostOccurrence {
  id: string;
  deadline: number;
  lease?: GenerationLease;
  subscriptionId?: string;
  event?: PluginHostMethodMap["plugin.observe"]["params"]["event"];
}

/** A package gets this long to register after it is spawned or woken; a loaded machine boots slowly. */
export const REGISTRATION_DEADLINE_MS = 30_000;

/**
 * The transport state the host shares with its extracted functions. Only the host constructs it
 * and hands it on; nothing outside the plugin host reads or writes it.
 */
export class HostCore {
  readonly readyGate = deferred<void>();
  readonly registrationGate = deferred<void>();
  readonly handlerValidators = new Map<string, HandlerValidators>();
  readonly framer = new PluginHostFramer();
  readonly correlations = new Map<string, PluginHostMethod>();
  readonly outputs = new Map<string, PluginHostJson>();
  readonly failures = new Map<string, Pick<PluginInvocationResult, "effects" | "reason">>();
  readonly occurrences = new Map<string, HostOccurrence>();
  readonly callbacks = new Map<string, Deferred<PluginHostSuccess["result"]>>();
  readonly callbackGuard = new PluginCallbackGuard();
  limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS;
  partial: number[] = [];
  reviewed: readonly ContributionDescriptor[];
  contributionMode: ContributionMode | undefined;
  lastTraffic: number;
  failed = false;
  fenced = false;
  /** Until the package has described its contributions an idle stop would cut its registration short. */
  registering = false;
  /** Open `host.keepAlive` holds of this worker by id, with the reason each gave; a fresh worker starts with none, so a park, crash or restart clears them. */
  readonly holds = new Map<string, string>();
  /** The host is stopping this worker for idleness: its new requests are refused so nothing outlives the stop. */
  parking = false;
  /** True when this launch woke a parked package: it must describe what was already reviewed. */
  resumed = false;
  /** The registry revision this worker was started with; its first describe may present it after other plugins changed the registry. */
  launchRevision: string | undefined;
  /** Why the package's last view was refused; its earlier view stays until a valid one replaces it. */
  viewFailure: string | undefined;

  readonly input: ProcessPluginHostInput;
  readonly model: PluginHostStateModel;
  readonly ops: HostOps;
  /** The owning host's clock, shared by every launch so receipts and deadlines agree. */
  readonly clock: AwakeClock;

  constructor(
    input: ProcessPluginHostInput,
    model: PluginHostStateModel,
    clock: AwakeClock,
    ops: HostOps,
  ) {
    this.input = input;
    this.model = model;
    this.clock = clock;
    this.ops = ops;
    this.lastTraffic = clock.now();
    this.reviewed = input.contributions?.reviewed ?? [];
  }
}
