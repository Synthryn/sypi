import type * as NodeFs from "node:fs";
import { mkdtempSync, realpathSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import {
  migratePluginState,
  readPluginMigrationBoundary,
  withStateMigrationPublication,
} from "../../../../packages/runtime/src/plugins/state-migration.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    renameSync: vi.fn<typeof NodeFs.renameSync>(fs.renameSync),
    unlinkSync: vi.fn<typeof NodeFs.unlinkSync>(fs.unlinkSync),
  };
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-migration-")));
  const path = join(root, "state.json");
  writePrivateJsonAtomic(path, { writes: ["initial"] }, 4096);
  const registry = new PluginGenerationRegistry();
  const graph = { revision: "one", packages: [] };
  registry.commit(graph, [], () => graph);
  return { path, registry, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

it("missing boundaries permit admission while invalid boundaries preserve an uncertain fence", () => {
  const f = fixture();
  try {
    const path = join(f.path, "..", "boundary.json");
    expect(readPluginMigrationBoundary(path)).toBeUndefined();
    const boundary = {
      version: 1,
      schema: 0,
      status: "migrated",
      previousDigest: `sha256:${"a".repeat(64)}`,
      excludedProfiles: ["other"],
    };
    writePrivateJsonAtomic(path, boundary, 4096);
    expect(readPluginMigrationBoundary(path)).toEqual(boundary);
    for (const invalid of [
      { ...boundary, version: 2 },
      { ...boundary, schema: -1 },
      { ...boundary, status: "complete" },
      { previousDigest: boundary.previousDigest, excludedProfiles: [] },
    ]) {
      writePrivateJsonAtomic(path, invalid, 4096);
      expect(readPluginMigrationBoundary(path)).toMatchObject({
        status: "uncertain",
        schema: null,
      });
    }
  } finally {
    f.cleanup();
  }
});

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
    expect(() => f.registry.acquire("one", "state-writer", "old writer", f.path)).toThrow(
      "incompatible",
    );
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
    expect(() => f.registry.acquire("one", "state-writer", "old A", f.path)).toThrow(
      "incompatible",
    );
    const stillPermitted = f.registry.acquire("one", "state-writer", "still compatible B", other);
    stillPermitted.release();
    permitted.release();
    await migrate(other);
    await migrate(f.path);
    expect(readPrivateJson(other, 4096)).toEqual({ migrated: { unaffectedWrite: true } });
    expect(readPrivateJson(f.path, 4096)).toEqual({
      migrated: { migrated: { writes: ["initial"] } },
    });
    for (const path of [f.path, other])
      expect(() => f.registry.acquire("one", "state-writer", "old store", path)).toThrow(
        "incompatible",
      );
    const next = { revision: "three", packages: [] };
    f.registry.commit(next, [], () => next);
    for (const path of [f.path, other]) {
      const writer = f.registry.acquire("three", "state-writer", "new store", path);
      writer.release();
    }
  } finally {
    f.cleanup();
  }
});

it("reports the blocking lease and bounds migration wait without changing state", async () => {
  const f = fixture();
  vi.useFakeTimers({ now: 1000 });
  const writer = f.registry.acquire("one", "state-writer", "leaked callback", f.path);
  let pending: Promise<void> | undefined;
  try {
    vi.setSystemTime(1250);
    expect(f.registry.drainStatus("one").leases).toContainEqual({
      id: writer.id,
      owner: "leaked callback",
      purpose: "state-writer",
      stateIdentity: f.path,
      ageMs: 250,
    });
    let failure: unknown;
    pending = migratePluginState({
      registry: f.registry,
      generation: "one",
      path: f.path,
      maxBytes: 4096,
      waitMs: 50,
      previous: { schema: 1, concurrentGenerationWrites: false },
      next: { schema: 2, concurrentGenerationWrites: false },
      transform: () => {
        throw new Error("must not transform while blocked");
      },
    }).catch((error: unknown) => {
      failure = error;
    });
    await vi.advanceTimersByTimeAsync(49);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toContain(
      `blocked by lease ${writer.id} (leaked callback, state-writer`,
    );
    expect(readPrivateJson(f.path, 4096)).toEqual({ writes: ["initial"] });
    expect(f.registry.drainStatus("one").references["resource"]).toBe(0);
    const control = f.registry.acquire("one", "state-writer", "after timeout", f.path);
    control.release();
    writer.release();
    expect(f.registry.drainStatus("one").leases).toEqual([]);
  } finally {
    writer.release();
    await pending;
    vi.useRealTimers();
    f.cleanup();
  }
});

it("restores existing and absent stores together when receipt publication fails", async () => {
  const f = fixture();
  const absent = join(f.path, "..", "new-state.json");
  try {
    const attempt = (refuse: boolean) =>
      withStateMigrationPublication(async (publish) => {
        for (const path of [f.path, absent])
          await migratePluginState({
            registry: f.registry,
            generation: "one",
            path,
            maxBytes: 4096,
            previous: { schema: 1, concurrentGenerationWrites: false },
            next: { schema: 2, concurrentGenerationWrites: false },
            transform: (old) => ({ migrated: old ?? null }),
          });
        expect(readPrivateJson(f.path, 4096)).toEqual({ writes: ["initial"] });
        expect(readPrivateJson(absent, 4096)).toBeUndefined();
        return publish(() => {
          expect(readPrivateJson(f.path, 4096)).toEqual({ migrated: { writes: ["initial"] } });
          expect(readPrivateJson(absent, 4096)).toEqual({ migrated: null });
          if (refuse) throw new Error("receipt refused");
        });
      });
    await expect(attempt(true)).rejects.toThrow("receipt refused");
    expect(readPrivateJson(f.path, 4096)).toEqual({ writes: ["initial"] });
    expect(readPrivateJson(absent, 4096)).toBeUndefined();
    for (const path of [f.path, absent]) {
      const writer = f.registry.acquire("one", "state-writer", "restored store", path);
      writer.release();
    }
    await attempt(false);
    expect(readPrivateJson(f.path, 4096)).toEqual({ migrated: { writes: ["initial"] } });
    expect(readPrivateJson(absent, 4096)).toEqual({ migrated: null });
    expect(f.registry.drainStatus("one").drained).toBe(true);
  } finally {
    f.cleanup();
  }
});

it.each(["before rename", "after rename"] as const)(
  "keeps writer authority consistent when standalone publication fails %s",
  async (boundary) => {
    const f = fixture();
    const fs = await vi.importActual<typeof NodeFs>("node:fs");
    let injected = false;
    try {
      if (boundary === "before rename")
        vi.mocked(renameSync).mockImplementation((source, target) => {
          if (String(source).startsWith(`${f.path}.tmp-`)) {
            injected = true;
            throw new Error("before rename");
          }
          fs.renameSync(source, target);
        });
      else
        vi.mocked(unlinkSync).mockImplementation((file) => {
          if (String(file).startsWith(`${f.path}.tmp-`)) {
            injected = true;
            throw new Error("after rename");
          }
          fs.unlinkSync(file);
        });
      await expect(
        migratePluginState({
          registry: f.registry,
          generation: "one",
          path: f.path,
          maxBytes: 4096,
          previous: { schema: 1, concurrentGenerationWrites: false },
          next: { schema: 2, concurrentGenerationWrites: false },
          transform: (old) => ({ migrated: old ?? null }),
        }),
      ).rejects.toThrow(boundary);
      expect(injected).toBe(true);
      expect(readPrivateJson(f.path, 4096)).toEqual(
        boundary === "after rename"
          ? { migrated: { writes: ["initial"] } }
          : { writes: ["initial"] },
      );
      let writerFailure: unknown;
      try {
        f.registry.acquire("one", "state-writer", "predecessor", f.path).release();
      } catch (error) {
        writerFailure = error;
      }
      expect(writerFailure).toEqual(
        boundary === "after rename"
          ? new Error("generation incompatible with migrated state")
          : undefined,
      );
      vi.mocked(renameSync).mockImplementation(fs.renameSync);
      vi.mocked(unlinkSync).mockImplementation(fs.unlinkSync);
      const successor = { revision: "successor", packages: [] };
      f.registry.commit(successor, [], () => successor);
      const writer = f.registry.acquire(successor.revision, "state-writer", "permitted", f.path);
      writePrivateJsonAtomic(f.path, { permitted: true }, 4096);
      writer.release();
      expect(readPrivateJson(f.path, 4096)).toEqual({ permitted: true });
    } finally {
      vi.mocked(renameSync).mockImplementation(fs.renameSync);
      vi.mocked(unlinkSync).mockImplementation(fs.unlinkSync);
      f.cleanup();
    }
  },
);

it("blocks generation admission until standalone migration publication completes", async () => {
  const f = fixture();
  try {
    const migration = migratePluginState({
      registry: f.registry,
      generation: "one",
      path: f.path,
      maxBytes: 4096,
      previous: { schema: 1, concurrentGenerationWrites: false },
      next: { schema: 2, concurrentGenerationWrites: false },
      transform: (old) => ({ migrated: old ?? null }),
    });
    const predecessor = { revision: "two", packages: [] };
    expect(() => f.registry.commit(predecessor, [], () => predecessor)).toThrow(
      "migration in progress",
    );
    await migration;
    expect(() => f.registry.acquire("one", "state-writer", "old", f.path)).toThrow("incompatible");
    const successor = { revision: "three", packages: [] };
    f.registry.commit(successor, [], () => successor);
    const writer = f.registry.acquire("three", "state-writer", "new", f.path);
    expect(readPrivateJson(f.path, 4096)).toEqual({ migrated: { writes: ["initial"] } });
    writePrivateJsonAtomic(f.path, { newFormat: true }, 4096);
    writer.release();
    expect(readPrivateJson(f.path, 4096)).toEqual({ newFormat: true });
  } finally {
    f.cleanup();
  }
});
