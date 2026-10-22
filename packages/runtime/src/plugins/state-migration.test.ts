import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPrivateJson, writePrivateJsonAtomic } from "../storage/private-files.ts";
import { PluginGenerationRegistry } from "./generations.ts";
import { migratePluginState } from "./state-migration.ts";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-migration-")));
  const path = join(root, "state.json");
  writePrivateJsonAtomic(path, { writes: ["initial"] }, 4096);
  const registry = new PluginGenerationRegistry();
  const graph = { revision: "one", packages: [] };
  registry.commit(graph, [], () => graph);
  return { path, registry, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

it("incompatible state waits for late writer and failed migration preserves old state", async () => {
  const f = fixture();
  try {
    const writer = f.registry.acquire("one", "state-writer", "test writer", f.path);
    let releaseWriter!: () => void;
    // ES2022 does not expose Promise.withResolvers.
    const gate = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    const delayedWrite = (async () => {
      await gate;
      writePrivateJsonAtomic(f.path, { writes: ["initial", "late"] }, 4096);
      writer.release();
    })();
    let transformed = false;
    const migration = migratePluginState({
      registry: f.registry,
      generation: "one",
      path: f.path,
      maxBytes: 4096,
      previous: { schema: 1, concurrentGenerationWrites: false },
      next: { schema: 2, concurrentGenerationWrites: false },
      transform: (state) => {
        transformed = true;
        expect(state).toEqual({ writes: ["initial", "late"] });
        throw new Error("migration failed");
      },
    });
    expect(transformed).toBe(false);
    expect(() => f.registry.acquire("one", "state-writer", "test writer", f.path)).toThrow(
      "fenced",
    );
    releaseWriter();
    await delayedWrite;
    await expect(migration).rejects.toThrow("migration failed");
    expect(readPrivateJson(f.path, 4096)).toEqual({ writes: ["initial", "late"] });
    expect(f.registry.current().graph.revision).toBe("one");
    const resumed = f.registry.acquire("one", "state-writer", "test writer", f.path);
    resumed.release();
    await migratePluginState({
      registry: f.registry,
      generation: "one",
      path: f.path,
      maxBytes: 4096,
      previous: { schema: 1, concurrentGenerationWrites: false },
      next: { schema: 2, concurrentGenerationWrites: false },
      transform: (state) => ({ migrated: state ?? null }),
    });
    expect(readPrivateJson(f.path, 4096)).toEqual({ migrated: { writes: ["initial", "late"] } });
    const afterSuccess = f.registry.acquire("one", "state-writer", "test writer", f.path);
    afterSuccess.release();
  } finally {
    f.cleanup();
  }
});

it("compatible state migration proceeds without waiting", async () => {
  const f = fixture();
  try {
    const writer = f.registry.acquire("one", "state-writer", "test writer", f.path);
    await migratePluginState({
      registry: f.registry,
      generation: "one",
      path: f.path,
      maxBytes: 4096,
      previous: { schema: 1, concurrentGenerationWrites: true },
      next: { schema: 2, concurrentGenerationWrites: true },
      transform: (state) => ({ compatible: true, original: state ?? null }),
    });
    expect(readPrivateJson(f.path, 4096)).toEqual({
      compatible: true,
      original: { writes: ["initial"] },
    });
    writePrivateJsonAtomic(f.path, { late: "preserved" }, 4096);
    writer.release();
    const nextWriter = f.registry.acquire("one", "state-writer", "test writer", f.path);
    expect(readPrivateJson(f.path, 4096)).toEqual({ late: "preserved" });
    nextWriter.release();
  } finally {
    f.cleanup();
  }
});

it("incompatible migration also waits for writers from older draining graphs", async () => {
  const f = fixture();
  try {
    const writer = f.registry.acquire("one", "state-writer", "test writer", f.path);
    const graph = { revision: "two", packages: [] };
    f.registry.commit(graph, [], () => graph);
    let migrated = false;
    const pending = migratePluginState({
      registry: f.registry,
      generation: "two",
      path: f.path,
      maxBytes: 4096,
      previous: { schema: 1, concurrentGenerationWrites: true },
      next: { schema: 2, concurrentGenerationWrites: false },
      transform: (state) => {
        migrated = true;
        return { original: state ?? null };
      },
    });
    expect(migrated).toBe(false);
    expect(() => f.registry.acquire("two", "state-writer", "test writer", f.path)).toThrow(
      "fenced",
    );
    expect(() => f.registry.retire("one")).toThrow("not drained");
    const next = { revision: "three", packages: [] };
    expect(() => f.registry.commit(next, [], () => next)).toThrow("migration in progress");
    writePrivateJsonAtomic(f.path, { late: true }, 4096);
    writer.release();
    await pending;
    expect(readPrivateJson(f.path, 4096)).toEqual({ original: { late: true } });
    expect(f.registry.retire("one").status).toBe("retired");
    f.registry.commit(next, [], () => next);
    expect(f.registry.current().graph.revision).toBe("three");
  } finally {
    f.cleanup();
  }
});

it("isolates two stores and permits sequential migrations against the same predecessor", async () => {
  const f = fixture();
  const other = join(f.path, "..", "other.json");
  try {
    writePrivateJsonAtomic(other, { untouched: true }, 4096);
    const held = f.registry.acquire("one", "state-writer", "store A writer", f.path);
    const old = { revision: "two", packages: [] };
    f.registry.commit(old, [], () => old);
    const migrate = (path: string) =>
      migratePluginState({
        registry: f.registry,
        generation: "two",
        path,
        maxBytes: 4096,
        previous: { schema: 1, concurrentGenerationWrites: false },
        next: { schema: 2, concurrentGenerationWrites: false },
        transform: (state) => ({ migrated: state ?? null }),
      });
    const pending = migrate(f.path);
    expect(() => f.registry.acquire("one", "state-writer", "blocked A", f.path)).toThrow("fenced");
    const permitted = f.registry.acquire("one", "state-writer", "unaffected B", other);
    writePrivateJsonAtomic(other, { unaffectedWrite: true }, 4096);
    held.release();
    await pending;
    expect(readPrivateJson(f.path, 4096)).toEqual({ migrated: { writes: ["initial"] } });
    expect(readPrivateJson(other, 4096)).toEqual({ unaffectedWrite: true });
    permitted.release();
    await migrate(other);
    await migrate(f.path);
    expect(readPrivateJson(other, 4096)).toEqual({ migrated: { unaffectedWrite: true } });
    expect(readPrivateJson(f.path, 4096)).toEqual({
      migrated: { migrated: { writes: ["initial"] } },
    });
    const resumed = f.registry.acquire("one", "state-writer", "resumed A", f.path);
    resumed.release();
  } finally {
    f.cleanup();
  }
});

it("reports the blocking lease and bounds migration wait without changing state", async () => {
  const f = fixture();
  const writer = f.registry.acquire("one", "state-writer", "leaked callback", f.path);
  try {
    expect(f.registry.drainStatus("one").leases).toContainEqual({
      id: writer.id,
      owner: "leaked callback",
      purpose: "state-writer",
      stateIdentity: f.path,
      ageMs: expect.any(Number),
    });
    await expect(
      migratePluginState({
        registry: f.registry,
        generation: "one",
        path: f.path,
        maxBytes: 4096,
        waitMs: 0,
        previous: { schema: 1, concurrentGenerationWrites: false },
        next: { schema: 2, concurrentGenerationWrites: false },
        transform: () => {
          throw new Error("must not transform while blocked");
        },
      }),
    ).rejects.toThrow(`blocked by lease ${writer.id} (leaked callback, state-writer`);
    expect(readPrivateJson(f.path, 4096)).toEqual({ writes: ["initial"] });
    expect(f.registry.drainStatus("one").references["resource"]).toBe(0);
    const control = f.registry.acquire("one", "state-writer", "after timeout", f.path);
    control.release();
    writer.release();
    expect(f.registry.drainStatus("one").leases).toEqual([]);
  } finally {
    writer.release();
    f.cleanup();
  }
});
