import { isDeepStrictEqual } from "node:util";
import type { HostFolder } from "./runtime-context.ts";
import { randomUUID } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import { PluginRefusal } from "./refusal.ts";
import type {
  PluginHostHandler,
  PluginHostInstance,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { GraphRevision } from "./install-receipts.ts";
import type { ContributionDescriptor } from "../../../protocol/src/plugin-contribution-contract.ts";

function manifestDeclares(
  manifest: GraphRevision["packages"][number]["review"]["manifest"],
  descriptor: ContributionDescriptor,
): boolean {
  const reviewed =
    descriptor.kind === "tool"
      ? manifest.tools
      : descriptor.kind === "loop"
        ? manifest.loops
        : descriptor.kind === "provider"
          ? manifest.providers
          : descriptor.kind === "layout"
            ? manifest.ui.layouts
            : undefined;
  if (reviewed) {
    // Wire objects have null prototypes; compare their data with the stored manifest.
    const data = structuredClone(descriptor);
    return reviewed.some((item) => isDeepStrictEqual(item, data));
  }
  if (descriptor.kind === "command")
    return manifest.commands.some(
      (command) =>
        command.id === descriptor.contributionId &&
        command.name === descriptor.name &&
        command.description === descriptor.description &&
        (descriptor.icon === undefined || descriptor.icon === command.icon) &&
        (descriptor.aliases === undefined ||
          isDeepStrictEqual([...descriptor.aliases], command.aliases ?? [])),
    );
  if (
    descriptor.kind === "observer" ||
    descriptor.kind === "session-event" ||
    descriptor.kind === "transforming-hook" ||
    descriptor.kind === "controller"
  )
    return manifest.hooks.some(
      (hook) =>
        hook.event === descriptor.phase &&
        // Text is given only to a package whose reviewed manifest declares it wants it.
        (!("includeText" in descriptor) || hook.includeText === true) &&
        (!("includeResults" in descriptor) || hook.includeResults === true),
    );
  if (descriptor.kind === "view")
    return (
      manifest.ui.portable &&
      manifest.ui.surfaces.includes(descriptor.placement.surface) &&
      (!descriptor.rich || manifest.ui.richRenderers?.includes(descriptor.rich.kind) === true)
    );
  if (descriptor.kind === "notification")
    return manifest.ui.portable && manifest.ui.surfaces.includes("session-panel");
  if (descriptor.kind === "component")
    return manifest.ui.portable && manifest.ui.surfaces.includes(descriptor.placement.slot);
  return false;
}
export type GenerationPurpose =
  | "invocation"
  | "callback"
  | "queued-work"
  | "resource"
  | "state-writer";
export interface GenerationBinding {
  readonly instance: PluginHostInstance;
  readonly handlers: readonly PluginHostHandler[];
  readonly config: PluginHostJson;
  /** The folder this host serves; absent is the launch folder. */
  readonly folder?: HostFolder;
}
export interface PluginGeneration {
  readonly graph: GraphRevision;
  readonly bindings: readonly GenerationBinding[];
}
export interface GenerationLease {
  readonly generation: PluginGeneration;
  readonly purpose: GenerationPurpose;
  readonly id: string;
  release(): void;
}
interface Entry {
  snapshot: PluginGeneration;
  selected: boolean;
  retired: boolean;
  references: Map<GenerationPurpose, number>;
  leases: Map<
    string,
    { owner: string; purpose: GenerationPurpose; stateIdentity: string | undefined; since: number }
  >;
  writerWaiters: Set<() => void>;
  drainWaiters: Set<() => void>;
  incompatibleStores: Set<string>;
}

/** Stored generations are shared with readers instead of copied, so nobody may change them. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** A prepared generation is still replaced while it is frozen into; leases see a frozen copy of it, made once. */
const preparedViews = new WeakMap<PluginGeneration, PluginGeneration>();
function frozenView(snapshot: PluginGeneration): PluginGeneration {
  if (Object.isFrozen(snapshot)) return snapshot;
  let view = preparedViews.get(snapshot);
  if (!view) preparedViews.set(snapshot, (view = deepFreeze(structuredClone(snapshot))));
  return view;
}

/** Runtime-owned graph selections. Retirement is explicit; zero references alone never unload code. */
export class PluginGenerationRegistry {
  private readonly entries = new Map<string, Entry>();
  private selected: string | undefined;
  private migrating = 0;
  private readonly fences = new Map<string, ReadonlySet<string>>();
  private readonly withdrawn = new Set<string>();
  private readonly prepared = new Map<string, PluginGeneration>();
  private readonly preparedWriters = new Map<string, Entry>();
  private readonly contracts = new Map<string, Map<string, ContributionDescriptor>>();
  private readonly frozenInstances = new Set<string>();
  /** The current hold; each release closes over its own, so a stale or second call frees nothing. */
  private holder: object | undefined;
  /** Callers waiting their turn, oldest first. */
  private readonly waiters: {
    readonly take: (release: () => void) => void;
    readonly fail: (error: PluginRefusal) => void;
  }[] = [];
  private closing = false;
  private released: (() => void) | undefined;
  private closed: Promise<void> | undefined;
  /** How long a waiter queues before it is refused as busy. */
  private readonly activationWaitMs: number;
  constructor(activationWaitMs = 30_000) {
    this.activationWaitMs = activationWaitMs;
  }

  holdActivation(): () => void {
    if (this.closing) throw new PluginRefusal("closing");
    // The turn passes straight from holder to waiter, so a free turn means nobody is queued.
    if (this.holder) throw new PluginRefusal("activating");
    return this.grant();
  }

  /** Takes the hold in turn; refused as busy only after others held it for the whole bound. */
  waitActivation(): Promise<() => void> {
    if (this.closing) return Promise.reject(new PluginRefusal("closing"));
    if (!this.holder) return Promise.resolve(this.grant());
    return new Promise((resolve, reject) => {
      const waiter = {
        take: (release: () => void) => {
          clearTimeout(timer);
          resolve(release);
        },
        fail: (error: PluginRefusal) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        // A timed-out waiter leaves the queue, so the hold never passes to it.
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        reject(new PluginRefusal("activating"));
      }, this.activationWaitMs);
      this.waiters.push(waiter);
    });
  }

  private grant(): () => void {
    const hold = {};
    this.holder = hold;
    return () => {
      if (this.holder !== hold) return;
      // Handed straight to the next waiter, so no sync caller can take it in between.
      const next = this.waiters.shift();
      if (next) next.take(this.grant());
      else {
        this.holder = undefined;
        this.released?.();
      }
    };
  }

  /** Refuses new and queued activations and resolves once the one in flight, if any, has let go. */
  close(): Promise<void> {
    this.closing = true;
    for (const waiter of this.waiters.splice(0)) waiter.fail(new PluginRefusal("closing"));
    this.closed ??= this.holder
      ? new Promise((resolve) => {
          this.released = resolve;
        })
      : Promise.resolve();
    return this.closed;
  }

  isPrepared(generation: string): boolean {
    return this.prepared.has(generation);
  }
  prepare(graph: GraphRevision, bindings: readonly GenerationBinding[], restoring = false): void {
    if (
      this.prepared.has(graph.revision) ||
      (this.entries.has(graph.revision) &&
        !(restoring && isDeepStrictEqual(this.current().graph, graph)))
    )
      throw new Error("generation already exists");
    this.prepared.set(graph.revision, structuredClone({ graph, bindings }));
  }
  discard(generation: string): void {
    const retained = new Set(
      this.entries.get(generation)?.snapshot.bindings.map(({ instance }) => instance.instanceId),
    );
    const contracts = this.contracts.get(generation);
    for (const binding of this.prepared.get(generation)?.bindings ?? []) {
      const { instance } = binding;
      if (instance.generation !== generation || retained.has(instance.instanceId)) continue;
      this.frozenInstances.delete(instance.instanceId);
      for (const key of contracts?.keys() ?? [])
        if (JSON.parse(key)[0] === instance.instanceId) contracts?.delete(key);
    }
    this.prepared.delete(generation);
    const writers = this.preparedWriters.get(generation);
    if (writers && writers.leases.size === 0) this.preparedWriters.delete(generation);
    if (!retained.size) this.contracts.delete(generation);
  }
  freeze(instance: PluginHostInstance, descriptors: readonly ContributionDescriptor[]): void {
    if (this.frozenInstances.has(instance.instanceId))
      throw new Error("contribution contract is frozen");
    const prepared = this.prepared.get(instance.generation);
    if (!prepared) throw new Error("generation is not prepared");
    const binding = prepared.bindings.find(
      (item) => item.instance.instanceId === instance.instanceId,
    );
    if (!binding) throw new Error("unbound prepared instance");
    const manifest = prepared.graph.packages.find(
      ({ review }) => review.sha256 === instance.package.digest,
    )?.review.manifest;
    if (!manifest || !descriptors.every((descriptor) => manifestDeclares(manifest, descriptor)))
      throw new Error("contribution exceeds reviewed manifest");
    const handlers = descriptors.flatMap((descriptor) =>
      descriptor.kind === "provider"
        ? [descriptor.prepare, descriptor.complete]
        : "handler" in descriptor
          ? [descriptor.handler]
          : "actionHandler" in descriptor && descriptor.actionHandler
            ? [descriptor.actionHandler]
            : [],
    );
    const candidate = { ...binding, handlers };
    const previous = prepared.bindings;
    this.prepared.set(instance.generation, {
      ...prepared,
      bindings: previous.map((item) => (item === binding ? candidate : item)),
    });
    try {
      if (!descriptors.every((descriptor) => this.declares(instance, descriptor)))
        throw new Error("contribution exceeds reviewed manifest");
      const frozen = this.contracts.get(instance.generation) ?? new Map();
      for (const descriptor of descriptors) {
        const key = JSON.stringify([instance.instanceId, descriptor.contributionId]);
        const prior = frozen.get(key);
        if (prior && JSON.stringify(prior) !== JSON.stringify(descriptor))
          throw new Error("contribution contract is frozen");
      }
      for (const descriptor of descriptors)
        frozen.set(
          JSON.stringify([instance.instanceId, descriptor.contributionId]),
          structuredClone(descriptor),
        );
      this.contracts.set(instance.generation, frozen);
      this.frozenInstances.add(instance.instanceId);
    } catch (error) {
      this.prepared.set(instance.generation, prepared);
      throw error;
    }
  }
  preparedBindings(generation: string): readonly GenerationBinding[] {
    const prepared = this.prepared.get(generation);
    if (!prepared) throw new Error("generation is not prepared");
    return structuredClone(prepared.bindings);
  }
  /** Rebind restarted executables after refusal without publishing a different selected graph. */
  restoreBindings(graph: GraphRevision): void {
    if (!isDeepStrictEqual(this.current().graph, graph))
      throw new Error("restoration graph is not selected");
    const bindings = this.preparedBindings(graph.revision);
    const previous = this.current().bindings;
    if (
      bindings.length !== previous.length ||
      bindings.some((binding, index) => {
        const prior = previous[index];
        return (
          !prior ||
          !isDeepStrictEqual(
            {
              ...binding,
              instance: {
                ...binding.instance,
                instanceId: prior.instance.instanceId,
                generation: prior.instance.generation,
              },
            },
            prior,
          )
        );
      })
    )
      throw new Error("restoration changed the selected binding contract");
    this.entry(graph.revision).snapshot = deepFreeze(structuredClone({ graph, bindings }));
    this.prepared.delete(graph.revision);
  }

  /** True when a folder may join the selected graph without a state migration in flight. */
  joinable(graph: GraphRevision): boolean {
    const selected = this.selectedSnapshot();
    return !this.migrating && !this.fences.size && isDeepStrictEqual(selected?.graph, graph);
  }
  /**
   * Adds the hosts of folders that just opened to the selected graph. Running bindings stay exactly
   * as they are, so their state-writer leases and every lease's frozen view are untouched; the
   * binding of a host that already stopped (its folder left) is replaced, never doubled.
   */
  join(graph: GraphRevision, hosted: ReadonlySet<string>): void {
    if (!this.joinable(graph)) throw new Error("join graph is not selected");
    const bindings = this.preparedBindings(graph.revision);
    const previous = this.selectedOrThrow().bindings;
    if (
      previous.some(
        (binding) =>
          hosted.has(binding.instance.instanceId) &&
          !bindings.some((other) => isDeepStrictEqual(other, binding)),
      )
    )
      throw new Error("join changed a hosted binding");
    this.entry(graph.revision).snapshot = deepFreeze(structuredClone({ graph, bindings }));
    this.prepared.delete(graph.revision);
  }

  /** Commit must be synchronous: durable graph selection and live selection share one turn. */
  commit(
    graph: GraphRevision,
    bindings: readonly GenerationBinding[],
    publish: () => GraphRevision,
  ): PluginGeneration {
    if (this.migrating) throw new Error("state migration in progress");
    if (this.entries.has(graph.revision)) throw new Error("generation already exists");
    const snapshot = structuredClone({ graph, bindings });
    for (const binding of snapshot.bindings) {
      if (
        (binding.instance.generation !== graph.revision &&
          !this.selectedOrThrow().bindings.some((retained) =>
            isDeepStrictEqual(retained, binding),
          )) ||
        !graph.packages.some(
          ({ review }) =>
            review.sha256 === binding.instance.package.digest &&
            review.manifest.identity.id === binding.instance.package.id &&
            review.manifest.identity.origin === binding.instance.package.origin,
        )
      )
        throw new Error("generation binding does not match reviewed graph");
    }
    publish();
    this.prepared.delete(graph.revision);
    if (this.selected !== undefined) this.entry(this.selected).selected = false;
    const writers = this.preparedWriters.get(graph.revision);
    this.preparedWriters.delete(graph.revision);
    this.entries.set(graph.revision, {
      snapshot: deepFreeze(snapshot),
      selected: true,
      retired: false,
      references: writers?.references ?? new Map(),
      leases: writers?.leases ?? new Map(),
      writerWaiters: writers?.writerWaiters ?? new Set(),
      drainWaiters: writers?.drainWaiters ?? new Set(),
      incompatibleStores: new Set(),
    });
    this.selected = graph.revision;
    return structuredClone(snapshot);
  }

  selects(instance: PluginHostInstance, snapshot?: PluginGeneration): boolean {
    const selected =
      snapshot ?? (this.selected === undefined ? undefined : this.entry(this.selected).snapshot);
    return (
      !this.withdrawn.has(instance.instanceId) &&
      (selected?.bindings.some((binding) => isDeepStrictEqual(binding.instance, instance)) ?? false)
    );
  }

  belongsTo(instance: PluginHostInstance, graphRevision: string): boolean {
    const entry = this.entries.get(graphRevision);
    return entry !== undefined && !entry.retired && this.selects(instance, entry.snapshot);
  }

  current(): PluginGeneration {
    return structuredClone(this.selectedOrThrow());
  }
  private selectedOrThrow(): PluginGeneration {
    if (this.selected === undefined) throw new Error("no selected generation");
    return this.entry(this.selected).snapshot;
  }
  /** The selected generation without a copy, for per-package checks; it is frozen. */
  selectedSnapshot(): PluginGeneration | undefined {
    return this.selected === undefined ? undefined : this.entry(this.selected).snapshot;
  }
  declares(instance: PluginHostInstance, descriptor: ContributionDescriptor): boolean {
    if (this.withdrawn.has(instance.instanceId)) return false;
    const contracts = this.contracts.get(instance.generation);
    if (contracts && this.frozenInstances.has(instance.instanceId)) {
      const frozen = contracts.get(
        JSON.stringify([instance.instanceId, descriptor.contributionId]),
      );
      if (!frozen || JSON.stringify(frozen) !== JSON.stringify(descriptor)) return false;
    }
    const prepared = this.prepared.get(instance.generation);
    const snapshot = prepared?.bindings.some(
      (binding) => binding.instance.instanceId === instance.instanceId,
    )
      ? prepared
      : this.entries.get(instance.generation)?.snapshot;
    const binding = snapshot?.bindings.find(
      (item) =>
        item.instance.instanceId === instance.instanceId &&
        item.instance.runtimeId === instance.runtimeId &&
        item.instance.profileId === instance.profileId &&
        item.instance.configRevision === instance.configRevision &&
        item.instance.stateNamespace === instance.stateNamespace &&
        item.instance.package.origin === instance.package.origin &&
        item.instance.package.id === instance.package.id &&
        item.instance.package.digest === instance.package.digest &&
        JSON.stringify(item.instance.package.version) === JSON.stringify(instance.package.version),
    );
    const manifest = snapshot?.graph.packages.find(
      ({ review }) =>
        review.sha256 === instance.package.digest &&
        review.manifest.identity.origin === instance.package.origin &&
        review.manifest.identity.id === instance.package.id &&
        review.manifest.identity.version.split(/[-+]/, 1)[0] ===
          `${instance.package.version.major}.${instance.package.version.minor}.${instance.package.version.patch}`,
    )?.review.manifest;
    if (!binding || !manifest) return false;
    const handler =
      "handler" in descriptor
        ? descriptor.handler
        : "actionHandler" in descriptor
          ? descriptor.actionHandler
          : null;
    if (
      handler &&
      !binding.handlers.some(
        (item) =>
          item.id === handler.id &&
          item.inputContract === handler.inputContract &&
          item.outputContract === handler.outputContract,
      )
    )
      return false;
    return manifestDeclares(manifest, descriptor);
  }

  /** Retained work may acquire child leases in a draining generation, never a retired one. */
  acquire(
    generation: string,
    purpose: GenerationPurpose,
    owner = generation,
    stateIdentity?: string,
  ): GenerationLease {
    let entry =
      this.entries.get(generation) ??
      (purpose === "state-writer" ? this.preparedWriters.get(generation) : undefined);
    if (!entry && purpose === "state-writer") {
      const snapshot = this.prepared.get(generation);
      if (snapshot) {
        entry = {
          snapshot,
          selected: false,
          retired: false,
          references: new Map(),
          leases: new Map(),
          writerWaiters: new Set(),
          drainWaiters: new Set(),
          incompatibleStores: new Set(),
        };
        this.preparedWriters.set(generation, entry);
      }
    }
    if (!entry) throw new Error("unknown generation");
    if (
      purpose === "state-writer" &&
      !this.entries.has(generation) &&
      !this.prepared.has(generation)
    )
      throw new Error("generation discarded with unresolved writers");
    if (entry.retired) throw new Error("generation retired");
    if (stateIdentity) stateIdentity = resolvePath(stateIdentity);
    if (purpose === "state-writer" && !stateIdentity)
      throw new Error("state writer requires a state identity");
    if (
      purpose === "state-writer" &&
      stateIdentity &&
      this.fences.get(stateIdentity)?.has(generation)
    )
      throw new Error("state writers fenced for migration");
    if (purpose === "state-writer" && stateIdentity && entry.incompatibleStores.has(stateIdentity))
      throw new Error("generation incompatible with migrated state");
    const id = randomUUID();
    entry.leases.set(id, { owner, purpose, stateIdentity, since: Date.now() });
    entry.references.set(purpose, (entry.references.get(purpose) ?? 0) + 1);
    let released = false;
    // Leases share one frozen generation instead of a copy each: a host's lifetime writer lease
    // never reads it, and 40 copies of a 40-package graph were most of the runtime's live heap.
    const snapshot = entry.snapshot;
    return {
      get generation() {
        return frozenView(snapshot);
      },
      purpose,
      id,
      release: () => {
        if (released) return;
        released = true;
        entry.leases.delete(id);
        entry.references.set(purpose, (entry.references.get(purpose) ?? 1) - 1);
        if (purpose === "state-writer") for (const resolve of entry.writerWaiters) resolve();
        for (const resolve of entry.drainWaiters) resolve();
        if (!entry.leases.size && !this.prepared.has(generation))
          this.preparedWriters.delete(generation);
      },
    };
  }

  drainStatus(generation: string) {
    const entry = this.entry(generation);
    return {
      selected: entry.selected,
      retired: entry.retired,
      references: Object.fromEntries(entry.references),
      leases: [...entry.leases].map(([id, lease]) => ({
        id,
        owner: lease.owner,
        purpose: lease.purpose,
        stateIdentity: lease.stateIdentity,
        ageMs: Math.max(0, Date.now() - lease.since),
      })),
      drained: [...entry.references.values()].every((count) => count === 0),
    };
  }
  async whenDrained(
    generation: string,
    stateDirectoryOwners: readonly string[] = [],
  ): Promise<void> {
    const entry = this.entry(generation);
    const drained = () =>
      [...entry.leases.values()].every(
        (lease) => lease.purpose === "state-writer" && stateDirectoryOwners.includes(lease.owner),
      );
    if (drained()) return;
    // ES2022 does not expose Promise.withResolvers.
    let settled!: () => void;
    await new Promise<void>((resolve) => {
      settled = () => {
        if (drained()) resolve();
      };
      entry.drainWaiters.add(settled);
    });
    entry.drainWaiters.delete(settled);
  }

  instanceDrained(instanceId: string, stateDirectoryOwners: readonly string[]): boolean {
    return [...this.entries.values()].every(
      (entry) =>
        !entry.snapshot.bindings.some(({ instance }) => instance.instanceId === instanceId) ||
        [...entry.leases.values()].every(
          (lease) => lease.purpose === "state-writer" && stateDirectoryOwners.includes(lease.owner),
        ),
    );
  }

  async whenInstanceDrained(
    instanceId: string,
    stateDirectoryOwners: readonly string[],
  ): Promise<void> {
    await Promise.all(
      [...this.entries]
        .filter(([, entry]) =>
          entry.snapshot.bindings.some(({ instance }) => instance.instanceId === instanceId),
        )
        .map(([generation]) => this.whenDrained(generation, stateDirectoryOwners)),
    );
  }

  retire(generation: string): { generation: string; status: "retired" } {
    const entry = this.entry(generation);
    if (
      entry.selected ||
      !this.drainStatus(generation).drained ||
      (this.selected !== undefined &&
        this.current().bindings.some(({ instance }) => instance.generation === generation))
    )
      throw new Error("generation not drained");
    entry.retired = true;
    return { generation, status: "retired" };
  }

  /** Fence a store; incompatible publication excludes old writers. Standalone callers hold
   * generation admission through release; activation instead publishes inside registry.commit.
   */
  async quiesceWriters(
    generation: string,
    stateIdentity: string,
    waitMs = 1000,
    blockAdmissionsUntilRelease = false,
  ): Promise<(published?: boolean) => void> {
    if (this.entry(generation).retired) throw new Error("generation writers unavailable");
    if (!Number.isFinite(waitMs) || waitMs < 0) throw new Error("invalid writer wait");
    stateIdentity = resolvePath(stateIdentity);
    if (this.fences.has(stateIdentity)) throw new Error("state migration in progress");
    this.migrating++;
    const entries = [...this.entries, ...this.preparedWriters].filter(
      ([, entry]) => !entry.retired,
    );
    this.fences.set(stateIdentity, new Set(entries.map(([id]) => id)));
    const retained = entries
      .filter(([id]) => this.entries.has(id))
      .map(([id]) => this.acquire(id, "resource", "state migration"));
    let released = false;
    const release = (published = false) => {
      if (released) return;
      released = true;
      if (blockAdmissionsUntilRelease) this.migrating--;
      if (published) for (const [, entry] of entries) entry.incompatibleStores.add(stateIdentity);
      this.fences.delete(stateIdentity);
      for (const lease of retained) lease.release();
    };
    const blockers = () =>
      entries.flatMap(([retainedGeneration, entry]) =>
        [...entry.leases]
          .filter(
            ([, lease]) =>
              lease.purpose === "state-writer" && lease.stateIdentity === stateIdentity,
          )
          .map(([id, lease]) => ({ id, generation: retainedGeneration, ...lease })),
      );
    let timer: NodeJS.Timeout | undefined;
    let notify: (() => void) | undefined;
    try {
      if (blockers().length) {
        // ES2022 does not expose Promise.withResolvers.
        await new Promise<void>((resolve, reject) => {
          notify = () => {
            if (!blockers().length) resolve();
          };
          for (const [, entry] of entries) entry.writerWaiters.add(notify);
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `state migration blocked by lease ${blockers()
                    .map(
                      (lease) =>
                        `${lease.id} (${lease.owner}, ${lease.purpose}, ${Date.now() - lease.since}ms)`,
                    )
                    .join(", ")}`,
                ),
              ),
            waitMs,
          );
        });
      }
      return release;
    } catch (error) {
      release();
      throw error;
    } finally {
      clearTimeout(timer);
      if (notify) for (const [, entry] of entries) entry.writerWaiters.delete(notify);
      if (!blockAdmissionsUntilRelease) this.migrating--;
    }
  }

  withdraw(instanceId: string): void {
    this.withdrawn.add(instanceId);
  }
  withdrawPackage(digest: string): void {
    for (const entry of this.entries.values())
      for (const { instance } of entry.snapshot.bindings)
        if (instance.package.digest === digest) this.withdraw(instance.instanceId);
  }

  /** Work leases retain the graph; a host's lifetime writer retains only its own package. */
  retirePackage(digest: string): readonly string[] {
    const remaining: string[] = [];
    if (this.selected !== undefined) {
      const selected = this.entry(this.selected);
      if (
        selected.snapshot.graph.packages.some(({ review }) => review.sha256 === digest) &&
        selected.snapshot.bindings.every(({ instance }) => this.withdrawn.has(instance.instanceId))
      ) {
        const empty = { revision: randomUUID(), packages: [] };
        this.commit(empty, [], () => empty);
      }
    }
    for (const [generation, entry] of this.entries) {
      if (
        entry.retired ||
        !entry.snapshot.graph.packages.some(({ review }) => review.sha256 === digest)
      )
        continue;
      const blockers = [...entry.leases].filter(([, lease]) => {
        if (lease.purpose !== "state-writer") return true;
        const binding = entry.snapshot.bindings.find(
          ({ instance }) => instance.instanceId === lease.owner,
        );
        return !binding || binding.instance.package.digest === digest;
      });
      if (blockers.length) {
        remaining.push(...blockers.map(([id]) => `generation lease ${id}`));
        continue;
      }
      const live = entry.snapshot.bindings.filter(
        ({ instance }) =>
          instance.package.digest === digest && !this.withdrawn.has(instance.instanceId),
      );
      if (live.length) {
        remaining.push(
          ...live.map(({ instance }) => `active generation ${generation}: ${instance.instanceId}`),
        );
        continue;
      }
      if (
        entry.leases.size ||
        entry.snapshot.bindings.some(({ instance }) => !this.withdrawn.has(instance.instanceId))
      )
        continue;
      entry.selected = false;
      entry.retired = true;
      if (this.selected === generation) this.selected = undefined;
    }
    return remaining;
  }

  snapshot(generation: string): PluginGeneration {
    return structuredClone(this.entry(generation).snapshot);
  }

  private entry(generation: string): Entry {
    const entry = this.entries.get(generation);
    if (!entry) throw new Error("unknown generation");
    return entry;
  }
}
