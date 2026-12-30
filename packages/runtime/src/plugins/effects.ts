import { createHash, randomUUID } from "node:crypto";
import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { encodePluginHostFrame } from "../../../protocol/src/plugin-host-codec.ts";
import { isPluginHostRevision } from "../../../protocol/src/plugin-host-guards.ts";
import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostEffectSpec,
  type PluginHostMethodMap,
  type PluginHostMutation,
  type PluginHostErrorKind,
} from "../../../protocol/src/plugin-host-contract.ts";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";

import { admittedPackageConfiguration } from "../profiles/plugin-packages.ts";
import type { PluginGenerationRegistry, GenerationLease } from "./generations.ts";
import { pluginStateWriterIdentity } from "./state-migration.ts";
import { noteEffectRefusal } from "../sessions/unattended-refusals.ts";

type Admit = PluginHostMethodMap["host.effect.admit"];
type Execute = PluginHostMethodMap["host.effect.execute"];
type Cancel = PluginHostMethodMap["host.effect.cancel"];
export type EffectCapability =
  | "state.read"
  | "state.write"
  | "presentation.publish"
  | "desktop.submit"
  | "network.request"
  | "job.register"
  | "workspace.open"
  | "url.open"
  | "command.prepare"
  | "session.handoff"
  | "dialog.ask"
  | "workspace.write"
  | "secret.read"
  | "channel"
  | "model.submit"
  | "model.background"
  | "model.request"
  | "tool.call"
  | "session.read"
  | "session.compact"
  | "session.name"
  | "tool.catalog"
  | "tool.nested"
  | "original.read"
  | "child.delegate"
  | "child.roles"
  | "child.status"
  | "child.await"
  | "child.start"
  | "child.cancel"
  | "child.worktree"
  | "child.handoff"
  | "child.message"
  | "child.revive"
  | "run.continue";
// These reach outside the package every time, so each needs the person's consent.
export const consentEffect = (effect: PluginHostEffectSpec): boolean =>
  effect.kind === "network.request" ||
  effect.kind === "workspace.write" ||
  effect.kind === "url.open" ||
  effect.kind === "command.prepare" ||
  effect.kind === "session.handoff";
export interface EffectOccurrenceInput {
  readonly instance: PluginHostInstance;
  readonly configRevision?: string;
  readonly identity?: {
    readonly runtimeId: string;
    readonly historyId: string;
    readonly sessionId: string;
  };
  readonly operationId: string | null;
  readonly dispatcherOccurrenceId?: string;
  readonly runId: string | null;
  readonly permissionMode: "declared" | "inherit-profile";
  readonly requestedCapabilities: readonly string[];
  readonly permissionCeiling: readonly EffectCapability[];
  readonly deadline: number;
  readonly purpose: "invocation" | "observation" | "client-action" | "initialization";
  readonly admittedConfig: PluginHostJson;
  readonly contributionId?: string;
  /** A request hook or settle controller: it may only publish presentation, at a bounded rate. */
  readonly hook?: true;
  readonly registryLease: string;
}
interface EffectAuthorityCheck {
  readonly phase: "admit" | "acquire" | "dispatch" | "release";
  readonly occurrenceId: string;
  readonly actionId: string | null;
  readonly actionRevision: string | null;
}
export interface EffectAuthority {
  /** Side-effect-free consent acquisition; only a validated receipt can refresh the epoch. */
  prepare?(
    effect: PluginHostEffectSpec,
    context: EffectBackendContext,
    epoch: number,
  ): Promise<{ epoch: number; current(): boolean; revalidate?(): Promise<boolean> }>;
  /** `epoch` fences stop, revocation and eligibility changes before they are acknowledged. */
  current(
    occurrence: EffectOccurrenceInput,
    effect: PluginHostEffectSpec,
    check: EffectAuthorityCheck,
  ): { epoch: number; allowed: boolean };
}
export interface EffectBackendContext {
  readonly occurrence: EffectOccurrenceInput;
  readonly occurrenceId: string;
  readonly actionId: string;
  readonly actionRevision: string;
  readonly signal: AbortSignal;
  readonly deadline: number;
  /** Repeat immediately before publication/send after any backend-owned await. */
  assertCurrent(): void;
}
interface EffectBackendSlot {
  dispatch(): Promise<PluginHostJson>;
  /** What a dispatch that did not complete has used so far; answered in place of its value. */
  partial?(): PluginHostJson;
  release(): void;
}
export interface EffectBackend {
  readonly capMs: number;
  /** Acquire approval/resource slot without effects. Release must also work before dispatch. */
  prepare(effect: PluginHostEffectSpec, context: EffectBackendContext): Promise<EffectBackendSlot>;
}
export class EffectRefusal extends Error {
  readonly kind: PluginHostErrorKind;
  constructor(kind: PluginHostErrorKind, message: string = kind) {
    super(message);
    this.kind = kind;
  }
}
/** A backend-observed failure with a definite effect state, never an ambiguous interruption. */
export class EffectFailure extends Error {
  readonly effects: "none" | "known";
  constructor(outcome: { effects: "none" | "known"; reason: string }) {
    super(outcome.reason);
    this.effects = outcome.effects;
  }
}
/** The backend confirms cancellation before any external dispatch occurred. */
export class EffectCancellation extends Error {}
interface Occurrence {
  input: EffectOccurrenceInput;
  actions: Map<string, Action>;
  closed: boolean;
}
interface Action {
  effect: PluginHostEffectSpec;
  bytes: number;
  revision: string;
  deadline: number;
  epoch: number;
  controller: AbortController;
  state: "admitted" | "waiting" | "dispatched" | "terminal";
  claim?: { epoch: number; current(): boolean; revalidate?(): Promise<boolean> };
  running?: boolean;
  settledAt?: number;
  result?: Execute["result"];
}

/** A replaced action counts this long, so a flood still reaches the limit. */
const REPLACED_MS = 60_000;

/** What a panel update, or a question about a child, is about: a newer one replaces it. */
function subjectOf(effect: PluginHostEffectSpec): string | undefined {
  if (effect.kind === "presentation.publish") return effect.registrationId;
  if (effect.kind === "child.await" || effect.kind === "child.status")
    return JSON.stringify([effect.kind, effect.parentRunId, effect.childRunId]);
  return undefined;
}

type EffectSettlementSink = (owner: EffectOccurrenceInput, outcome: Execute["result"]) => void;

/** Bounded, non-replayable authority owned by the connection; never exported through the SDK. */
export class PluginEffectLedger {
  private readonly occurrences = new Map<string, Occurrence>();
  /** Tool names of the active packages in a profile. */
  installedTools: ((instance: PluginHostInstance) => readonly string[]) | undefined;
  offline: (() => boolean) | undefined;
  private readonly authority: EffectAuthority;
  private readonly backends: Partial<Record<PluginHostEffectSpec["kind"], EffectBackend>>;
  private readonly now: () => number;
  private readonly contributionMode: ContributionMode | undefined;
  private readonly settlementSink: EffectSettlementSink | undefined;
  private actionCount = 0;
  private readonly fencedInstances = new Set<string>();
  private actionBytes = 0;
  constructor(
    authority: EffectAuthority,
    backends: Partial<Record<PluginHostEffectSpec["kind"], EffectBackend>>,
    now: () => number = () => performance.now(),
    contributionMode?: ContributionMode,
    settlementSink?: EffectSettlementSink,
  ) {
    this.authority = authority;
    this.backends = backends;
    this.now = now;
    this.contributionMode = contributionMode;
    this.settlementSink = settlementSink;
  }
  issue(input: EffectOccurrenceInput): string {
    if (this.fencedInstances.has(input.instance.instanceId))
      throw new EffectRefusal("stale-instance");
    if (
      this.occurrences.size >= 128 ||
      input.deadline <= this.now() ||
      (input.permissionMode === "inherit-profile" && input.requestedCapabilities.length)
    )
      throw new EffectRefusal("occurrence-conflict");
    // A UUID fits the smallest negotiable identifier bound (64 bytes).
    const id = randomUUID();
    this.occurrences.set(id, { input: structuredClone(input), actions: new Map(), closed: false });
    return id;
  }
  private occurrence(params: { instanceId: string; occurrenceId: string }): Occurrence {
    const record = this.occurrences.get(params.occurrenceId);
    if (!record || record.closed || record.input.instance.instanceId !== params.instanceId)
      throw new EffectRefusal("stale-instance");
    return record;
  }
  /** Whether an execute request only waits for a child to finish. */
  awaitsChild(params: Execute["params"]): boolean {
    const action = this.occurrences.get(params.occurrenceId)?.actions.get(params.actionId);
    return action?.effect.kind === "child.await";
  }
  readConfiguration(
    params: PluginHostMethodMap["host.configuration.read"]["params"],
  ): PluginHostMethodMap["host.configuration.read"]["result"] {
    const { input } = this.occurrence(params);
    if (this.fencedInstances.has(input.instance.instanceId))
      throw new EffectRefusal("stale-instance");
    if (input.deadline <= this.now()) throw new EffectRefusal("deadline-exceeded");
    if (input.purpose === "initialization") throw new EffectRefusal("not-authorized");
    return {
      instanceId: params.instanceId,
      occurrenceId: params.occurrenceId,
      configRevision: input.configRevision ?? input.instance.configRevision,
      configuration: admittedPackageConfiguration(
        input.admittedConfig,
        input.instance.profileId,
        input.instance.package.origin,
        input.instance.package.id,
      ),
      ...(params.includeInstalledTools
        ? { installedTools: this.installedTools?.(input.instance) ?? [] }
        : {}),
    };
  }
  private allowed(
    record: Occurrence,
    effect: PluginHostEffectSpec,
    check: EffectAuthorityCheck,
    epoch?: number,
  ): number {
    const cap = effect.kind === "state.compare-exchange" ? "state.write" : effect.kind;
    const current = this.authority.current(
      structuredClone(record.input),
      structuredClone(effect),
      check,
    );
    if (
      this.fencedInstances.has(record.input.instance.instanceId) ||
      record.closed ||
      !record.input.permissionCeiling.includes(cap) ||
      (record.input.permissionMode === "declared" &&
        !record.input.requestedCapabilities.includes(cap)) ||
      !current.allowed ||
      (epoch !== undefined && epoch !== current.epoch)
    ) {
      if (check.phase === "admit") noteEffectRefusal(record.input.runId, effect);
      throw new EffectRefusal("not-authorized");
    }
    return current.epoch;
  }
  admit(params: Admit["params"]): Admit["result"] {
    // Apply the same closed-schema and complete-frame boundary to internal callers.
    const frame = encodePluginHostFrame(
      { jsonrpc: "2.0", id: "p:validate", method: "host.effect.admit", params },
      {
        direction: "plugin-to-host",
        protocol: { major: 1, minor: 1 },
        features: ["host.supervision.v1", "host.effects.v1", "host.child-work.v1"],
        ...(this.contributionMode ? { contributionMode: this.contributionMode } : {}),
      },
    );
    const record = this.occurrence(params);
    if (record.input.purpose === "initialization") throw new EffectRefusal("not-authorized");
    if (this.actionCount >= 128 || this.actionBytes + frame.length > 262144)
      throw new EffectRefusal("limit-exceeded");
    const effect = structuredClone(params.effect);
    if (
      effect.kind === "network.request" &&
      Object.entries(effect.headers).some(
        ([name, value]) =>
          /^(authorization|proxy-authorization|cookie|set-cookie|host|x-api-key|api-key)$/iu.test(
            name,
          ) ||
          !/^[!#$%&'*+.^_`|~0-9a-z-]+$/iu.test(name) ||
          /[\r\n]/u.test(value),
      )
    )
      throw new EffectRefusal("not-authorized");
    const backend = this.backends[effect.kind];
    if (!backend) throw new EffectRefusal("unavailable");
    if (
      (effect.kind === "network.request" || effect.kind === "model.background") &&
      this.offline?.()
    )
      throw new EffectRefusal("unavailable", "offline mode is on");
    const epoch = this.allowed(record, effect, {
      phase: "admit",
      occurrenceId: params.occurrenceId,
      actionId: null,
      actionRevision: null,
    });
    const deadline = Math.min(
      record.input.deadline,
      this.now() + params.remainingMs,
      this.now() + backend.capMs,
    );
    if (deadline <= this.now()) throw new EffectRefusal("deadline-exceeded");
    const actionId = randomUUID();
    const revision = randomUUID();
    this.actionCount++;
    this.actionBytes += frame.length;
    record.actions.set(actionId, {
      effect,
      bytes: frame.length,
      revision,
      deadline,
      epoch,
      controller: new AbortController(),
      state: "admitted",
    });
    return {
      instanceId: params.instanceId,
      occurrenceId: params.occurrenceId,
      actionId,
      actionRevision: revision,
      remainingMs: Math.max(1, Math.floor(deadline - this.now())),
    };
  }
  private action(params: Cancel["params"] | Execute["params"]): {
    record: Occurrence;
    action: Action;
  } {
    const record = this.occurrence(params);
    const action = record.actions.get(params.actionId);
    if (!action) throw new EffectRefusal("stale-scope");
    return { record, action };
  }
  private recordSettlement(
    record: Occurrence,
    action: Action,
    result: Execute["result"],
  ): Execute["result"] {
    let reported = result;
    try {
      this.settlementSink?.(structuredClone(record.input), structuredClone(result));
    } catch {
      action.running = true;
      reported = { ...result, reason: "settlement-incomplete" };
    }
    // Keep the occurrence/replay fence, but charge frame capacity only while work is unsettled.
    if (!action.running) {
      this.actionBytes -= action.bytes;
      action.bytes = 0;
    }
    action.result = { ...reported, value: null };
    return reported;
  }
  async execute(params: Execute["params"]): Promise<Execute["result"]> {
    const { record, action } = this.action(params);
    if (
      Object.keys(params).some(
        (key) =>
          !["instanceId", "occurrenceId", "actionId", "actionRevision", "remainingMs"].includes(
            key,
          ),
      )
    )
      throw new EffectRefusal("stale-contract");
    if (action.revision !== params.actionRevision) throw new EffectRefusal("revision-conflict");
    if (action.state !== "admitted") throw new EffectRefusal("already-terminal");
    const backend = this.backends[action.effect.kind];
    if (!backend) throw new EffectRefusal("unavailable");
    action.state = "waiting";
    action.running = true;
    // Waiting for approval is bounded by the occurrence, not the effect's own budget, which starts
    // once the approval is in.
    const budgetMs = action.deadline - this.now();
    if (this.authority.prepare) action.deadline = Math.max(action.deadline, record.input.deadline);
    let approving = this.authority.prepare !== undefined;
    let timedOut: string | undefined;
    const result = (
      status: Execute["result"]["status"],
      effects: Execute["result"]["effects"],
      value: PluginHostJson = null,
      reason: string | null = null,
    ): Execute["result"] => ({
      instanceId: params.instanceId,
      occurrenceId: params.occurrenceId,
      actionId: params.actionId,
      status,
      effects,
      value,
      reason,
    });
    const context: EffectBackendContext = {
      occurrence: structuredClone(record.input),
      occurrenceId: params.occurrenceId,
      actionId: params.actionId,
      actionRevision: action.revision,
      signal: action.controller.signal,
      get deadline() {
        return action.deadline;
      },
      assertCurrent: () => {
        if (
          this.now() >= action.deadline ||
          action.controller.signal.aborted ||
          (action.claim && !action.claim.current())
        )
          throw new EffectRefusal("not-authorized");
        this.allowed(
          record,
          action.effect,
          {
            occurrenceId: params.occurrenceId,
            actionId: params.actionId,
            actionRevision: action.revision,
            phase: "dispatch",
          },
          action.epoch,
        );
      },
    };
    const binding = {
      occurrenceId: params.occurrenceId,
      actionId: params.actionId,
      actionRevision: action.revision,
    };
    let slot: EffectBackendSlot | undefined;
    let dispatched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cleanupFailed = false;
    const partial = () => (dispatched ? (slot?.partial?.() ?? null) : null);
    const work = async () => {
      try {
        this.allowed(record, action.effect, { ...binding, phase: "acquire" }, action.epoch);
        if (this.now() >= action.deadline || action.controller.signal.aborted)
          return result("cancelled", "none");
        if (this.authority.prepare) {
          const claim = await this.authority.prepare(
            structuredClone(action.effect),
            context,
            action.epoch,
          );
          if (!claim.current()) throw new EffectRefusal("not-authorized");
          action.epoch = claim.epoch;
          action.claim = claim;
        }
        if (approving) {
          approving = false;
          action.deadline = Math.min(record.input.deadline, this.now() + budgetMs);
          arm();
        }
        slot = await backend.prepare(structuredClone(action.effect), context);
        if (action.claim && !action.claim.current()) throw new EffectRefusal("not-authorized");
        this.allowed(record, action.effect, { ...binding, phase: "dispatch" }, action.epoch);
        if (this.now() >= action.deadline || action.controller.signal.aborted)
          return result("cancelled", "none");
        // No await between the final authority check, single-use claim and backend dispatch.
        dispatched = true;
        action.state = "dispatched";
        const value = await slot.dispatch();
        // Keep truthful settlement, but never release newly revoked sensitive data.
        if (this.now() >= action.deadline || action.controller.signal.aborted)
          return result(
            "completed",
            "known",
            partial(),
            this.now() >= action.deadline ? "deadline-exceeded" : "cancelled",
          );
        try {
          if (
            action.effect.kind === "model.submit" &&
            action.claim &&
            !action.claim.current() &&
            (await action.claim.revalidate?.())
          )
            action.epoch = action.claim.epoch;
          this.allowed(record, action.effect, { ...binding, phase: "release" }, action.epoch);
          if (action.claim && !action.claim.current()) throw new EffectRefusal("not-authorized");
        } catch {
          return result("completed", "known", partial(), "not-authorized");
        }
        const completed = result("completed", "known", value);
        encodePluginHostFrame(
          { jsonrpc: "2.0", id: "p:validate", result: completed },
          {
            direction: "host-to-plugin",
            responseMethod: "host.effect.execute",
            protocol: { major: 1, minor: 1 },
            features: ["host.supervision.v1", "host.effects.v1", "host.child-work.v1"],
          },
        );
        return completed;
      } catch (error) {
        if (error instanceof EffectRefusal && !dispatched && error.kind === "not-authorized")
          noteEffectRefusal(record.input.runId, action.effect);
        if (error instanceof EffectFailure)
          return result("failed", error.effects, partial(), error.message);
        if (error instanceof EffectCancellation)
          return result("cancelled", "none", null, error.message);
        const none = !dispatched || error instanceof EffectRefusal;
        return result(
          none ? "refused" : "unknown",
          none ? "none" : "unknown",
          none ? null : partial(),
          error instanceof EffectRefusal ? error.message : "unavailable",
        );
      } finally {
        try {
          slot?.release();
        } catch {
          cleanupFailed = true;
        }
      }
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          timedOut = approving ? "timed out waiting for approval" : "deadline-exceeded";
          action.controller.abort();
        },
        Math.max(0, action.deadline - this.now()),
      );
    };
    const interrupted = new Promise<Execute["result"]>((resolve) => {
      const stop = () =>
        resolve(
          result(
            dispatched ? "unknown" : "cancelled",
            dispatched ? "unknown" : "none",
            partial(),
            timedOut ?? null,
          ),
        );
      action.controller.signal.addEventListener("abort", stop, { once: true });
      arm();
    });
    const pending = work().then((outcome) => {
      const settled = cleanupFailed ? { ...outcome, reason: "cleanup-incomplete" } : outcome;
      action.running = cleanupFailed;
      const recorded = this.recordSettlement(record, action, settled);
      if (record.closed && !action.running) this.close(params.occurrenceId);
      return recorded;
    });
    const settled = await Promise.race([pending, interrupted]);
    clearTimeout(timer);
    action.state = "terminal";
    if (!action.result) this.recordSettlement(record, action, settled);
    action.settledAt = this.now();
    this.forgetReplaced(record, action);
    return settled;
  }
  /** Old actions stop counting once one that replaces them settles; a forgotten id cannot run again. */
  private forgetReplaced(record: Occurrence, latest: Action): void {
    const subject = subjectOf(latest.effect);
    if (subject === undefined || latest.running || record.closed) return;
    for (const [id, action] of record.actions) {
      if (
        action === latest ||
        action.running ||
        action.settledAt === undefined ||
        this.now() - action.settledAt < REPLACED_MS ||
        subjectOf(action.effect) !== subject
      )
        continue;
      this.actionCount--;
      this.actionBytes -= action.bytes;
      record.actions.delete(id);
    }
  }
  cancel(params: Cancel["params"]): Cancel["result"] {
    const { record, action } = this.action(params);
    const terminal = action.state === "terminal";
    action.controller.abort();
    if (action.state === "admitted") {
      action.state = "terminal";
      this.recordSettlement(record, action, {
        instanceId: params.instanceId,
        occurrenceId: params.occurrenceId,
        actionId: params.actionId,
        status: "cancelled",
        effects: "none",
        value: null,
        reason: params.reason,
      });
    }
    return {
      instanceId: params.instanceId,
      actionId: params.actionId,
      status: terminal ? "already-terminal" : "accepted",
    };
  }
  /** Revocation calls this before acknowledging withdrawal. */
  fence(profileId: string): void {
    for (const record of this.occurrences.values())
      if (record.input.instance.profileId === profileId)
        for (const action of record.actions.values()) action.controller.abort();
  }
  close(occurrenceId: string): void {
    const record = this.occurrences.get(occurrenceId);
    if (!record) return;
    record.closed = true;
    for (const action of record.actions.values()) action.controller.abort();
    if ([...record.actions.values()].some((action) => action.running)) return;
    for (const action of record.actions.values()) {
      this.actionCount--;
      this.actionBytes -= action.bytes;
    }
    this.occurrences.delete(occurrenceId);
  }
  idle(occurrenceId: string): boolean {
    const record = this.occurrences.get(occurrenceId);
    return !record || ![...record.actions.values()].some((action) => action.running);
  }
  fenceInstance(instanceId: string): void {
    this.fencedInstances.add(instanceId);
  }
  closeInstance(instanceId: string): void {
    this.fenceInstance(instanceId);
    for (const [id, record] of this.occurrences)
      if (record.input.instance.instanceId === instanceId) this.close(id);
  }
  pendingInstance(instanceId: string): number {
    return [...this.occurrences.values()]
      .filter((record) => record.input.instance.instanceId === instanceId)
      .reduce(
        (count, record) =>
          count + [...record.actions.values()].filter((action) => action.running).length,
        0,
      );
  }
  closeAll(): void {
    for (const id of this.occurrences.keys()) this.close(id);
  }
}

// Attribution must not eat into the 64 KiB budget of the document itself.
const attributedStateBytes = 131072;
/** Private per-package documents; the namespace derives only from authenticated ownership. */
export class PrivateEffectState implements EffectBackend {
  readonly capMs = 120000;
  private readonly directory: string;
  private readonly publish: typeof writePrivateJsonAtomic;
  private readonly stateRoot: string;
  private readonly generations: PluginGenerationRegistry | undefined;
  constructor(
    stateRoot: string,
    workspace: string,
    publish = writePrivateJsonAtomic,
    generations?: PluginGenerationRegistry,
  ) {
    this.stateRoot = stateRoot;
    this.generations = generations;
    this.publish = publish;
    this.directory = openPrivateSubdirectory(stateRoot, workspace, "plugin-effects");
  }
  /** Older hash-only documents cannot be attributed safely and are never guessed. One pass over the directory. */
  scanOwners() {
    const owned: { path: string; owner: string[] }[] = [];
    let unattributed = false;
    for (const name of readdirSync(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
      const path = join(this.directory, name);
      const document = readPrivateJson(path, attributedStateBytes) as
        | { owner?: unknown }
        | undefined;
      const owner = document?.owner;
      if (
        !Array.isArray(owner) ||
        owner.length !== 5 ||
        !owner.every((part) => typeof part === "string") ||
        `${createHash("sha256").update(JSON.stringify(owner)).digest("hex")}.json` !== name
      ) {
        unattributed = true;
        continue;
      }
      owned.push({ path, owner: owner });
    }
    return { owned, unattributed };
  }
  /** `scan` lets a caller asking for many packages read the directory once. */
  packageData(origin: string, packageId: string, scan = this.scanOwners()) {
    const namespaces = new Map<string, { profileId: string; namespace: string }>();
    const files: { path: string; owner: string[] }[] = [];
    for (const file of scan.owned) {
      const { owner } = file;
      if (owner[1] !== origin || owner[2] !== packageId) continue;
      const profileId = owner[0] as string;
      const namespace = owner[3] as string;
      namespaces.set(JSON.stringify([profileId, namespace]), { profileId, namespace });
      files.push(file);
    }
    return { namespaces: [...namespaces.values()], unattributed: scan.unattributed, files };
  }
  purgePackage(origin: string, packageId: string): readonly string[] {
    const data = this.packageData(origin, packageId);
    for (const { path, owner } of data.files) {
      withPrivateFileLock(path, () => {
        // Revalidate ownership under the document lock before deleting.
        const current = readPrivateJson(path, attributedStateBytes) as
          | { owner?: unknown }
          | undefined;
        if (JSON.stringify(current?.owner) !== JSON.stringify(owner))
          throw new Error("plugin state ownership changed");
        unlinkSync(path);
      });
    }
    return data.unattributed ? ["unattributed legacy plugin state retained"] : [];
  }
  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    if (effect.kind !== "state.read" && effect.kind !== "state.compare-exchange")
      throw new EffectRefusal("unavailable");
    const { instance } = context.occurrence;
    const owner = [
      instance.profileId,
      instance.package.origin,
      instance.package.id,
      instance.stateNamespace,
      effect.key,
    ];
    const name = createHash("sha256").update(JSON.stringify(owner)).digest("hex");
    const path = join(this.directory, `${name}.json`);
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        let publishing = false;
        let writer: GenerationLease | undefined;
        try {
          writer = this.generations?.acquire(
            instance.generation,
            "state-writer",
            context.occurrenceId,
            pluginStateWriterIdentity(this.stateRoot, instance.package),
          );
          return withPrivateFileLock(path, () => {
            context.assertCurrent();
            const snapshot = readPrivateJson(path, attributedStateBytes) as
              | {
                  revision: string;
                  value: PluginHostJson;
                  mutation: PluginHostMutation;
                  owner?: string[];
                }
              | undefined;
            if (snapshot !== undefined) {
              const { owner: _owner, ...document } = snapshot;
              if (Buffer.byteLength(JSON.stringify(document)) + 1 > 65536)
                throw new EffectRefusal("unavailable");
              if (
                !snapshot ||
                typeof snapshot !== "object" ||
                (Object.keys(snapshot).length !== 3 && Object.keys(snapshot).length !== 4) ||
                (snapshot.owner !== undefined &&
                  JSON.stringify(snapshot.owner) !== JSON.stringify(owner)) ||
                !Object.hasOwn(snapshot, "value") ||
                !isPluginHostRevision(snapshot.revision)
              )
                throw new EffectRefusal("unavailable");
              const metadata = snapshot.mutation;
              if (
                !metadata ||
                typeof metadata !== "object" ||
                Object.keys(metadata).length !== 8 ||
                ![
                  metadata.occurrenceId,
                  metadata.actionId,
                  metadata.packageDigest,
                  metadata.generation,
                  metadata.afterRevision,
                ].every(isPluginHostRevision) ||
                ![metadata.operationId, metadata.runId, metadata.beforeRevision].every(
                  (value) => value === null || isPluginHostRevision(value),
                ) ||
                metadata.afterRevision !== snapshot.revision
              )
                throw new EffectRefusal("unavailable");
            }
            if (effect.kind === "state.read") {
              if (!snapshot) return { revision: null, value: null, mutation: null };
              // Attribute legacy data only when its exact authenticated key is known.
              if (!snapshot.owner) this.publish(path, { ...snapshot, owner }, attributedStateBytes);
              return {
                revision: snapshot.revision,
                value: snapshot.value,
                mutation: snapshot.mutation,
              } as unknown as PluginHostJson;
            }
            if ((snapshot?.revision ?? null) !== effect.expectedRevision)
              throw new EffectRefusal("revision-conflict");
            const revision = randomUUID();
            const mutation: PluginHostMutation = {
              occurrenceId: context.occurrenceId,
              actionId: context.actionId,
              packageDigest: instance.package.digest,
              generation: instance.generation,
              operationId: context.occurrence.operationId,
              runId: context.occurrence.runId,
              beforeRevision: snapshot?.revision ?? null,
              afterRevision: revision,
            };
            const next = { revision, value: effect.value, mutation, owner };
            // Serialize/bound before entering publication; later failures remain uncertain.
            if (Buffer.byteLength(JSON.stringify(next)) + 1 > 65536)
              throw new EffectRefusal("limit-exceeded");
            // A committed value must fit a later managed read, not just the on-disk document.
            try {
              encodePluginHostFrame(
                {
                  jsonrpc: "2.0",
                  id: `p:${"\u0000".repeat(254)}`,
                  result: {
                    instanceId: instance.instanceId,
                    occurrenceId: "\u0000".repeat(256),
                    actionId: "\u0000".repeat(256),
                    status: "completed",
                    effects: "known",
                    // Same shape and cast as the state.read response above.
                    value: { revision, value: effect.value, mutation } as unknown as PluginHostJson,
                    reason: null,
                  },
                },
                {
                  direction: "host-to-plugin",
                  responseMethod: "host.effect.execute",
                  protocol: { major: 1, minor: 1 },
                  features: ["host.supervision.v1", "host.effects.v1"],
                },
              );
            } catch {
              throw new EffectRefusal("limit-exceeded");
            }
            publishing = true;
            this.publish(path, next, 65536);
            return { revision, mutation } as unknown as PluginHostJson;
          });
        } catch (error) {
          if (publishing || error instanceof EffectRefusal) throw error;
          throw new EffectRefusal("unavailable");
        } finally {
          writer?.release();
        }
      },
      release() {},
    };
  }
}
