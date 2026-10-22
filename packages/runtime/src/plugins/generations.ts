import type {
  PluginHostHandler,
  PluginHostInstance,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { GraphRevision } from "./install-receipts.ts";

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
}
export interface PluginGeneration {
  readonly graph: GraphRevision;
  readonly bindings: readonly GenerationBinding[];
}
export interface GenerationLease {
  readonly generation: PluginGeneration;
  readonly purpose: GenerationPurpose;
  release(): void;
}
interface Entry {
  snapshot: PluginGeneration;
  selected: boolean;
  retired: boolean;
  references: Map<GenerationPurpose, number>;
  writersBlocked: boolean;
  writerWaiters: Set<() => void>;
}

/** Runtime-owned graph selections. Retirement is explicit; zero references alone never unload code. */
export class PluginGenerationRegistry {
  private readonly entries = new Map<string, Entry>();
  private selected: string | undefined;
  private migrating = false;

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
        binding.instance.generation !== graph.revision ||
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
    if (this.selected !== undefined) this.entry(this.selected).selected = false;
    this.entries.set(graph.revision, {
      snapshot,
      selected: true,
      retired: false,
      references: new Map(),
      writersBlocked: false,
      writerWaiters: new Set(),
    });
    this.selected = graph.revision;
    return structuredClone(snapshot);
  }

  current(): PluginGeneration {
    if (this.selected === undefined) throw new Error("no selected generation");
    return structuredClone(this.entry(this.selected).snapshot);
  }

  /** Retained work may acquire child leases in a draining generation, never a retired one. */
  acquire(generation: string, purpose: GenerationPurpose): GenerationLease {
    const entry = this.entry(generation);
    if (entry.retired) throw new Error("generation retired");
    if (purpose === "state-writer" && entry.writersBlocked)
      throw new Error("state writers fenced for migration");
    entry.references.set(purpose, (entry.references.get(purpose) ?? 0) + 1);
    let released = false;
    return {
      generation: structuredClone(entry.snapshot),
      purpose,
      release: () => {
        if (released) return;
        released = true;
        entry.references.set(purpose, (entry.references.get(purpose) ?? 1) - 1);
        if (purpose === "state-writer" && entry.references.get(purpose) === 0)
          for (const resolve of entry.writerWaiters) resolve();
      },
    };
  }

  drainStatus(generation: string) {
    const entry = this.entry(generation);
    return {
      selected: entry.selected,
      retired: entry.retired,
      references: Object.fromEntries(entry.references),
      drained: [...entry.references.values()].every((count) => count === 0),
    };
  }

  retire(generation: string): { generation: string; status: "retired" } {
    const entry = this.entry(generation);
    if (entry.selected || !this.drainStatus(generation).drained)
      throw new Error("generation not drained");
    entry.retired = true;
    return { generation, status: "retired" };
  }

  /** Graph-level fence includes older draining generations, not just the selected predecessor. */
  async quiesceWriters<T>(generation: string, migrate: () => Promise<T>): Promise<T> {
    const entry = this.entry(generation);
    if (entry.retired || entry.writersBlocked) throw new Error("generation writers unavailable");
    if (this.migrating) throw new Error("state migration in progress");
    this.migrating = true;
    const fenced = [...this.entries.entries()].filter(
      ([, value]) => !value.retired && !value.writersBlocked,
    );
    const leases = fenced.map(([id]) => this.acquire(id, "resource"));
    for (const [, value] of fenced) value.writersBlocked = true;
    try {
      await Promise.all(
        fenced.map(async ([, value]) => {
          if ((value.references.get("state-writer") ?? 0) !== 0) {
            // ES2022 does not expose Promise.withResolvers.
            await new Promise<void>((resolve) => value.writerWaiters.add(resolve));
          }
        }),
      );
      return await migrate();
    } catch (error) {
      for (const [, value] of fenced) value.writersBlocked = false;
      throw error;
    } finally {
      for (const [, value] of fenced) value.writerWaiters.clear();
      for (const lease of leases) lease.release();
      this.migrating = false;
    }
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
