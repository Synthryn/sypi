import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import type * as NodeFs from "node:fs";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  readdirSync,
  lstatSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { c } from "tar";
import { expect, it, vi } from "vitest";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import {
  activateLocalGraph,
  type LocalActivationInput,
} from "../../../../packages/runtime/src/plugins/activation.ts";
import {
  InstallReceiptStore,
  type GraphRevision,
} from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import { ARCHIVE_LIMITS } from "../../../../packages/runtime/src/plugins/installer.ts";
import {
  PluginGenerationRegistry,
  type GenerationBinding,
} from "../../../../packages/runtime/src/plugins/generations.ts";
import { migratePluginState } from "../../../../packages/runtime/src/plugins/state-migration.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
} from "../../../../packages/runtime/src/plugins/hooks.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof NodeFs>();
  return { ...fs, unlinkSync: vi.fn<typeof NodeFs.unlinkSync>(fs.unlinkSync) };
});

const writable = (path: string) => {
  if (!lstatSync(path).isDirectory()) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) writable(join(path, name));
};
function fixture() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-activation-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const options = { workspaceDirectory, stateDirectory: join(root, "private") };
  const manifest: PluginManifest = {
    manifestVersion: 1,
    identity: {
      origin: "https://plugins.example",
      id: "sample",
      version: "1.0.0",
      digest: `sha256:${"a".repeat(64)}`,
    },
    hostProtocol: "1.x",
    platforms: ["darwin-arm64"],
    dependencies: [],
    entry: { kind: "declarative" },
    runtimes: [],
    commands: [],
    tools: [],
    hooks: [],
    ui: { portable: true, surfaces: [] },
    state: { schema: 1, concurrentGenerationWrites: false },
    requestedCapabilities: [],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [],
      modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
      contextBytes: { status: "estimated", value: 0 },
      tokens: { status: "estimated", value: 0 },
    },
  };
  writeFileSync(join(workspaceDirectory, "plugin-manifest.json"), JSON.stringify(manifest));
  const artifactPath = join(root, "package.tgz");
  const pack = (files = ["plugin-manifest.json"]) => {
    c(
      { cwd: workspaceDirectory, gzip: true, sync: true, file: artifactPath, portable: true },
      files,
    );
    return {
      sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
      manifest,
    };
  };
  const store = new InstallReceiptStore(options);
  const input = (review = pack()) => ({
    packages: [{ artifactPath, review, approvalReceipt: store.approve(review, "user-instance") }],
    requested: [manifest.identity],
    qualification: { hostProtocol: "1.0.0", platform: "darwin-arm64" },
    ready: async (graph: GraphRevision) => {
      // A real minimal declarative host checks the staged contribution it will admit.
      for (const item of graph.packages)
        expect(
          JSON.parse(readFileSync(join(item.directory, "plugin-manifest.json"), "utf8")),
        ).toEqual(item.review.manifest);
    },
  });
  const cleanup = () => {
    writable(root);
    rmSync(root, { recursive: true, force: true });
  };
  return { root, workspaceDirectory, artifactPath, manifest, pack, store, options, input, cleanup };
}
it("changed artifact or unsafe archive preserves the active graph", async () => {
  const f = fixture();
  try {
    const initial = await activateLocalGraph(f.store, f.input());
    const admitted = f.store.currentGraphRevisionForAdmission();
    const assertRefused = async (input: LocalActivationInput, reason: RegExp) => {
      await expect(activateLocalGraph(f.store, input)).rejects.toThrow(reason);
      expect(f.store.currentGraphRevisionForAdmission()).toEqual(initial.graph);
      // Every denied variant has a real permitted activation control, not reject-all evidence.
      const control = await activateLocalGraph(f.store, f.input());
      expect(control.graph.packages).toHaveLength(1);
      initial.graph = control.graph;
    };
    const changed = f.input();
    writeFileSync(f.artifactPath, "changed after approval");
    await assertRefused(changed, /digest/);
    symlinkSync("plugin-manifest.json", join(f.workspaceDirectory, "link"));
    await assertRefused(f.input(f.pack(["plugin-manifest.json", "link"])), /links/);
    writeFileSync(join(f.workspaceDirectory, "large"), Buffer.alloc(ARCHIVE_LIMITS.entryBytes + 1));
    await assertRefused(f.input(f.pack(["plugin-manifest.json", "large"])), /size limit/);
    for (let i = 0; i < ARCHIVE_LIMITS.entries; i++)
      writeFileSync(join(f.workspaceDirectory, `f${i}`), "");
    await assertRefused(
      f.input(
        f.pack([
          "plugin-manifest.json",
          ...Array.from({ length: ARCHIVE_LIMITS.entries }, (_, i) => `f${i}`),
        ]),
      ),
      /entry count/,
    );
    // Tar's maintained writer produces a genuine traversal header, without a custom archive engine.
    c(
      {
        cwd: f.workspaceDirectory,
        gzip: true,
        sync: true,
        file: f.artifactPath,
        preservePaths: true,
        prefix: "../escape",
      },
      ["plugin-manifest.json"],
    );
    const traversalReview = {
      sha256: `sha256:${createHash("sha256").update(readFileSync(f.artifactPath)).digest("hex")}`,
      manifest: f.manifest,
    };
    await assertRefused(f.input(traversalReview), /unsafe archive path/);
    expect(admitted.revision).not.toBe(initial.graph.revision);
    expect(admitted.packages).toEqual(initial.graph.packages);
  } finally {
    f.cleanup();
  }
});

it("ready graph commits once and recovery preserves its selected generation", async () => {
  const f = fixture();
  try {
    const first = await activateLocalGraph(f.store, f.input());
    f.store.acknowledge(first.transactionId);
    const next = f.input();
    await expect(
      activateLocalGraph(f.store, {
        ...next,
        ready: async (graph) => {
          await next.ready(graph);
          throw new Error("host refused before commit");
        },
      }),
    ).rejects.toThrow("refused");
    expect(
      new InstallReceiptStore(f.options)
        .recover()
        .transactions.some((item) => item.status === "prepared" || item.status === "interrupted"),
    ).toBe(false);
    // A genuine crash leaves a prepared transaction that was never committed.
    f.store.prepare(first.graph.revision, first.graph);
    const reopened = new InstallReceiptStore(f.options);
    expect(reopened.recover().graph).toEqual(first.graph);
    expect(reopened.recover().transactions.some((item) => item.status === "interrupted")).toBe(
      true,
    );
    const selected = await activateLocalGraph(reopened, f.input());
    // Crash after commit, without acknowledge: reopening performs no host callback or install.
    writeFileSync(f.artifactPath, "source no longer usable");
    const dead = spawnSync(process.execPath, ["--eval", ""], { timeout: 2000 });
    expect(dead.status).toBe(0);
    const receipts = join(f.options.stateDirectory, "plugin-install-receipts");
    const receiptFile = readdirSync(receipts).find((name) => name.endsWith(".json"));
    if (!receiptFile) throw new Error("Missing published installation receipt");
    writeFileSync(
      join(receipts, `${receiptFile}.lock`),
      JSON.stringify({ pid: dead.pid, token: "b".repeat(32) }),
      { mode: 0o600 },
    );
    const recovered = new InstallReceiptStore(f.options);
    expect(recovered.recover().graph).toEqual(selected.graph);
    expect(
      recovered.recover().transactions.find((item) => item.id === selected.transactionId)?.status,
    ).toBe("committed");
    expect(() => recovered.commit(selected.transactionId)).toThrow("not committable");
    recovered.acknowledge(selected.transactionId);
    recovered.acknowledge(selected.transactionId);
    expect(recovered.currentGraphRevisionForAdmission()).toEqual(selected.graph);
  } finally {
    f.cleanup();
  }
});

it("activation requires approval bound to the reviewed digest and permissions", async () => {
  const f = fixture();
  try {
    const approved = f.input();
    const item = approved.packages[0];
    if (!item) throw new Error("Expected a selected package");
    await expect(
      activateLocalGraph(f.store, {
        ...approved,
        packages: [{ ...item, approvalReceipt: "missing" }],
      }),
    ).rejects.toThrow("approval");
    const changedReview = {
      ...item.review,
      manifest: { ...f.manifest, permissionMode: "inherit-profile" as const },
    };
    await expect(
      activateLocalGraph(f.store, { ...approved, packages: [{ ...item, review: changedReview }] }),
    ).rejects.toThrow("approval");
    await expect(
      activateLocalGraph(f.store, {
        ...approved,
        packages: [{ ...item, review: { ...item.review, sha256: `sha256:${"b".repeat(64)}` } }],
      }),
    ).rejects.toThrow("approval");
    expect(f.store.currentGraphRevisionForAdmission().packages).toEqual([]);
    const allowed = await activateLocalGraph(f.store, approved);
    expect(allowed.graph.packages[0]?.review).toEqual(item.review);
    const changed = f.input();
    writeFileSync(
      join(f.workspaceDirectory, "plugin-manifest.json"),
      JSON.stringify({ ...f.manifest, requestedCapabilities: ["process"] }),
    );
    const reboundDigest = f.pack();
    const mismatch = f.input(reboundDigest);
    await expect(activateLocalGraph(f.store, mismatch)).rejects.toThrow("manifest differs");
    expect(f.store.currentGraphRevisionForAdmission()).toEqual(allowed.graph);
    expect(changed.packages[0]?.review.manifest).toEqual(f.manifest);
  } finally {
    f.cleanup();
  }
});

it("staged activation reuses only reviewed bytes from the current graph", async () => {
  const f = fixture();
  try {
    const approved = f.input();
    const first = await activateLocalGraph(f.store, approved);
    const installed = first.graph.packages[0];
    const approval = approved.packages[0];
    if (!installed || !approval) throw new Error("missing installed package");
    const staged = {
      ...approved,
      packages: [{ ...installed, approvalReceipt: approval.approvalReceipt }],
    };
    const committed = vi.fn<(graph: GraphRevision) => void>();
    const refused = vi.fn<(graph: GraphRevision) => void>();
    const next = await activateLocalGraph(f.store, { ...staged, committed, refused });
    expect(next.graph.packages).toEqual(first.graph.packages);
    expect(committed).toHaveBeenCalledExactlyOnceWith(next.graph);
    expect(refused).not.toHaveBeenCalled();
    await expect(
      activateLocalGraph(f.store, {
        ...staged,
        committed,
        refused,
        ready: async () => {
          throw new Error("readiness refused");
        },
      }),
    ).rejects.toThrow("readiness refused");
    expect(refused).toHaveBeenCalledTimes(1);
    expect(committed).toHaveBeenCalledTimes(1);
    await expect(
      activateLocalGraph(f.store, {
        ...staged,
        packages: [{ ...installed, directory: f.root, approvalReceipt: approval.approvalReceipt }],
      }),
    ).rejects.toThrow("staged package is not in the current graph");
    expect(f.store.currentGraphRevisionForAdmission()).toEqual(next.graph);
  } finally {
    f.cleanup();
  }
});

it("same-digest executable refresh fences non-concurrent old writers", async () => {
  const f = fixture();
  const registry = new PluginGenerationRegistry();
  try {
    Object.assign(f.manifest, { entry: { kind: "process", command: "node", args: [] } });
    writeFileSync(join(f.workspaceDirectory, "plugin-manifest.json"), JSON.stringify(f.manifest));
    const input = f.input();
    const generations = {
      registry,
      bindings: () => [],
      stateIdentity: () => join(f.root, "state"),
    };
    const first = await activateLocalGraph(f.store, { ...input, generations });
    const installed = first.graph.packages[0];
    const approval = input.packages[0];
    if (!installed || !approval) throw new Error("installed package missing");
    const writer = registry.acquire(
      first.graph.revision,
      "state-writer",
      "old executable",
      generations.stateIdentity(),
    );
    const refresh = {
      ...input,
      packages: [{ ...installed, approvalReceipt: approval.approvalReceipt }],
      generations,
    };
    try {
      await expect(activateLocalGraph(f.store, refresh)).rejects.toThrow("old executable");
      expect(registry.current().graph.revision).toBe(first.graph.revision);
    } finally {
      writer.release();
    }
    const next = await activateLocalGraph(f.store, refresh);
    expect(next.graph.revision).not.toBe(first.graph.revision);
  } finally {
    f.cleanup();
  }
});

it("old invocation retains generation while new admission selects its replacement", async () => {
  const f = fixture();
  try {
    const registry = new PluginGenerationRegistry();
    const config = { mode: "original" };
    const bindings = (graph: GraphRevision): GenerationBinding[] => {
      const selected = graph.packages[0];
      if (!selected) throw new Error("Expected a selected package");
      return [
        {
          instance: {
            runtimeId: "runtime",
            instanceId: graph.revision,
            generation: graph.revision,
            profileId: "profile",
            configRevision: config.mode,
            stateNamespace: `${config.mode}-state`,
            package: {
              ...f.manifest.identity,
              version: { major: 1, minor: 0, patch: 0 },
              digest: selected.review.sha256,
            },
          },
          handlers: [{ id: "command", inputContract: config.mode, outputContract: "result-v1" }],
          config,
        },
      ];
    };
    const first = await activateLocalGraph(f.store, {
      ...f.input(),
      generations: { registry, bindings },
    });
    const invocation = registry.acquire(first.graph.revision, "invocation");
    config.mode = "replacement";
    writeFileSync(join(f.workspaceDirectory, "replacement"), "replacement implementation");
    const nextInput = f.input(f.pack(["plugin-manifest.json", "replacement"]));
    const second = await activateLocalGraph(f.store, {
      ...nextInput,
      generations: { registry, bindings, stateIdentity: () => join(f.root, "state") },
      ready: async (graph) => {
        expect(registry.current().graph.revision).toBe(first.graph.revision);
        await nextInput.ready(graph);
      },
    });
    const admission = registry.acquire(registry.current().graph.revision, "invocation");
    expect(admission.generation.graph.revision).toBe(second.graph.revision);
    expect(admission.generation.bindings[0]?.instance.package.digest).not.toBe(
      invocation.generation.bindings[0]?.instance.package.digest,
    );
    expect(admission.generation.bindings[0]?.instance.stateNamespace).toBe("replacement-state");
    expect(admission.generation.bindings[0]?.config).toEqual({ mode: "replacement" });
    const callback = registry.acquire(invocation.generation.graph.revision, "callback");
    expect(callback.generation).toEqual(invocation.generation);
    expect(callback.generation.bindings[0]).toMatchObject({
      instance: {
        generation: first.graph.revision,
        stateNamespace: "original-state",
        configRevision: "original",
        package: { digest: first.graph.packages[0]?.review.sha256 },
      },
      handlers: [{ id: "command", inputContract: "original", outputContract: "result-v1" }],
      config: { mode: "original" },
    });
    expect(() => registry.retire(first.graph.revision)).toThrow("not drained");
    callback.release();
    invocation.release();
    expect(registry.retire(first.graph.revision).status).toBe("retired");
    admission.release();
  } finally {
    f.cleanup();
  }
});

it.each(["readiness", "binding", "receipt"] as const)(
  "discards a staged migration after %s refusal and preserves old-format writers",
  async (failure) => {
    const f = fixture();
    const registry = new PluginGenerationRegistry();
    let receiptFailure: { mockRestore(): void } | undefined;
    try {
      const first = await activateLocalGraph(f.store, {
        ...f.input(),
        generations: { registry, bindings: () => [] },
      });
      const path = join(f.root, "state.json");
      writePrivateJsonAtomic(path, { oldFormat: "original" }, 4096);
      const attempt = (refuse: boolean) =>
        activateLocalGraph(f.store, {
          ...f.input(),
          generations: {
            registry,
            bindings: () => {
              if (refuse && failure === "binding")
                return [
                  {
                    instance: { generation: "wrong" },
                  } as GenerationBinding,
                ];
              return [];
            },
          },
          ready: async () => {
            await migratePluginState({
              registry,
              generation: first.graph.revision,
              path,
              maxBytes: 4096,
              previous: { schema: 1, concurrentGenerationWrites: false },
              next: { schema: 2, concurrentGenerationWrites: false },
              transform: (state) => ({ newFormat: state ?? null }),
            });
            expect(readPrivateJson(path, 4096)).toEqual({ oldFormat: "original" });
            expect(() =>
              registry.acquire(first.graph.revision, "state-writer", "old", path),
            ).toThrow("fenced");
            if (refuse && failure === "readiness") throw new Error("readiness refused");
            if (refuse && failure === "receipt")
              receiptFailure = vi.spyOn(f.store, "commit").mockImplementation(() => {
                throw new Error("receipt refused");
              });
          },
        });
      await expect(attempt(true)).rejects.toThrow(
        failure === "binding" ? "binding does not match" : `${failure} refused`,
      );
      receiptFailure?.mockRestore();
      expect(registry.current().graph).toEqual(first.graph);
      expect(f.store.currentGraphRevisionForAdmission()).toEqual(first.graph);
      const writer = registry.acquire(
        first.graph.revision,
        "state-writer",
        "old-format writer",
        path,
      );
      expect(readPrivateJson(path, 4096)).toEqual({ oldFormat: "original" });
      writePrivateJsonAtomic(path, { oldFormat: "still writable" }, 4096);
      expect(readPrivateJson(path, 4096)).toEqual({ oldFormat: "still writable" });
      writer.release();
      writePrivateJsonAtomic(path, { oldFormat: "original" }, 4096);
      const control = await attempt(false);
      expect(registry.current().graph).toEqual(control.graph);
      expect(readPrivateJson(path, 4096)).toEqual({ newFormat: { oldFormat: "original" } });
      expect(() =>
        registry.acquire(first.graph.revision, "state-writer", "retained old writer", path),
      ).toThrow("incompatible");
      const nextWriter = registry.acquire(
        control.graph.revision,
        "state-writer",
        "new-format writer",
        path,
      );
      writePrivateJsonAtomic(path, { newFormat: "writable" }, 4096);
      nextWriter.release();
    } finally {
      receiptFailure?.mockRestore();
      f.cleanup();
    }
  },
);

it.each([
  [true, "lock"],
  [false, "lock"],
  [true, "temporary"],
  [false, "temporary"],
] as const)(
  "preserves published migrated state with live registry %s after %s cleanup failure",
  async (live, cleanup) => {
    const f = fixture();
    const registry = new PluginGenerationRegistry();
    const selection = live ? { generations: { registry, bindings: () => [] } } : {};
    const unlink = vi.mocked(unlinkSync);
    try {
      const first = await activateLocalGraph(f.store, { ...f.input(), ...selection });
      if (!live) registry.commit(first.graph, [], () => first.graph);
      const held = registry.acquire(first.graph.revision, "invocation");
      const path = join(f.root, "state.json");
      writePrivateJsonAtomic(path, { oldFormat: true }, 4096);
      const input = f.input();
      const realUnlink = (await vi.importActual<typeof NodeFs>("node:fs")).unlinkSync;
      let injected = false;
      let revisionAtCleanup: string | undefined;
      await expect(
        activateLocalGraph(f.store, {
          ...input,
          ...selection,
          ready: async () => {
            await migratePluginState({
              registry,
              generation: first.graph.revision,
              path,
              maxBytes: 4096,
              previous: { schema: 1, concurrentGenerationWrites: false },
              next: { schema: 2, concurrentGenerationWrites: false },
              transform: (old) => ({ newFormat: old ?? null }),
            });
            unlink.mockImplementation((file) => {
              if (
                cleanup === "lock"
                  ? String(file).endsWith(".json.lock")
                  : String(file).includes(".json.tmp-")
              ) {
                // Only receipt commit runs after readiness; prepare/approval already finished.
                injected = true;
                revisionAtCleanup = f.store.currentGraphRevisionForAdmission().revision;
                throw new Error("receipt cleanup failed");
              }
              realUnlink(file);
            });
          },
        }),
      ).rejects.toThrow("receipt cleanup failed");
      unlink.mockImplementation(realUnlink);
      expect(injected).toBe(true);
      const published = f.store.currentGraphRevisionForAdmission();
      expect(published.revision).not.toBe(first.graph.revision);
      expect(revisionAtCleanup).toBe(published.revision);
      expect(readPrivateJson(path, 4096)).toEqual({ newFormat: { oldFormat: true } });
      expect(() =>
        registry.acquire(held.generation.graph.revision, "state-writer", "old writer", path),
      ).toThrow("incompatible");
      if (!live) registry.commit(published, [], () => published);
      expect(registry.current().graph).toEqual(published);
      const writer = registry.acquire(published.revision, "state-writer", "new writer", path);
      writePrivateJsonAtomic(path, { newFormat: "writable" }, 4096);
      writer.release();
      expect(readPrivateJson(path, 4096)).toEqual({ newFormat: "writable" });
      held.release();
    } finally {
      unlink.mockReset();
      unlink.mockImplementation((await vi.importActual<typeof NodeFs>("node:fs")).unlinkSync);
      f.cleanup();
    }
  },
);

it.each(["none", "backup"] as const)(
  "committed activation and host deactivation retain captured identity after %s cleanup",
  async (cleanup) => {
    const f = fixture();
    const events = new PluginEventPublisher();
    const captures: CommittedPluginEvent[] = [];
    const publish = events.publish.bind(events);
    vi.spyOn(events, "publish").mockImplementation((event) => {
      captures.push(structuredClone(event));
      publish(event);
    });
    const registry = new PluginGenerationRegistry();
    const first = await activateLocalGraph(f.store, {
      ...f.input(),
      generations: { registry, bindings: () => [] },
    });
    const path = join(f.root, "state.json");
    writePrivateJsonAtomic(path, { old: true }, 4096);
    const realUnlink = (await vi.importActual<typeof NodeFs>("node:fs")).unlinkSync;
    let backupFailure = false;
    let host: ProcessPluginHost | undefined;
    let binding: GenerationBinding | undefined;
    try {
      await expect(
        activateLocalGraph(f.store, {
          ...f.input(),
          events,
          ready: async () => {
            throw new Error("not ready");
          },
        }),
      ).rejects.toThrow("not ready");
      expect(captures).toEqual([]);
      const activation = activateLocalGraph(f.store, {
        ...f.input(),
        events,
        generations: {
          registry,
          bindings: () => {
            if (!binding) throw new Error("missing ready instance");
            return [binding];
          },
        },
        ready: async (graph) => {
          const item = graph.packages[0];
          if (!item) throw new Error("missing selected package");
          const instance = {
            runtimeId: "runtime",
            instanceId: "activated-instance",
            profileId: "original-profile",
            configRevision: "original-config",
            generation: graph.revision,
            stateNamespace: "state",
            package: {
              origin: f.manifest.identity.origin,
              id: f.manifest.identity.id,
              digest: item.review.sha256,
              version: { major: 1, minor: 0, patch: 0 },
            },
          };
          binding = { instance, handlers: [], config: { original: true } };
          host = await ProcessPluginHost.start({
            executable: realpathSync(process.execPath),
            argv: [
              fileURLToPath(
                new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
              ),
              "echo",
              JSON.stringify(instance.package),
            ],
            cwd: f.root,
            env: {},
            stateRoot: f.root,
            instance,
            grants: { revision: "grants", actions: [] },
            readiness: {
              packageCompatible: true,
              currentAuthority: true,
              registrationValidators: true,
            },
            handlers: [],
            ledger: new PluginHostReservationModel(),
            events,
          });
          await host.ready;
          expect(captures).toEqual([]);
          if (cleanup === "backup") {
            await migratePluginState({
              registry,
              generation: first.graph.revision,
              path,
              maxBytes: 4096,
              previous: { schema: 1, concurrentGenerationWrites: false },
              next: { schema: 2, concurrentGenerationWrites: false },
              transform: (old) => ({ migrated: old ?? null }),
            });
            vi.mocked(unlinkSync).mockImplementation((file) => {
              if (String(file).endsWith(".backup")) {
                backupFailure = true;
                throw new Error("backup cleanup failed");
              }
              realUnlink(file);
            });
          }
        },
      });
      const error: unknown = await activation.then(
        () => null,
        (failure: unknown) => failure,
      );
      expect(error).toEqual(cleanup === "backup" ? new Error("backup cleanup failed") : null);
      expect(backupFailure).toBe(cleanup === "backup");
      expect(readPrivateJson(path, 4096)).toEqual(
        cleanup === "backup" ? { migrated: { old: true } } : { old: true },
      );
      vi.mocked(unlinkSync).mockImplementation(realUnlink);
      expect(captures).toHaveLength(1);
      expect(registry.current().graph).toEqual(f.store.currentGraphRevisionForAdmission());
      if (!binding || !host) throw new Error("missing activated host");
      const original = structuredClone(binding.instance);
      Object.assign(binding.instance, {
        profileId: "later-profile",
        configRevision: "later-config",
      });
      await host.shutdown();
      await host.shutdown("failed");
      expect(captures.map(({ event }) => event.phase)).toEqual([
        "plugin.activated",
        "plugin.deactivated",
      ]);
      for (const capture of captures) {
        expect(capture.origin).toEqual({
          profileId: original.profileId,
          configRevision: original.configRevision,
          submissionId: null,
        });
        expect(capture.event.subject).toMatchObject({
          instanceId: original.instanceId,
          generation: original.generation,
          package: original.package,
        });
        expect(capture.event.context).toEqual({
          kind: "configuration",
          runtimeId: original.runtimeId,
          profileId: original.profileId,
          configRevision: original.configRevision,
        });
      }
      expect(captures[0]?.event.eventId).not.toBe(captures[1]?.event.eventId);
    } finally {
      vi.mocked(unlinkSync).mockImplementation(realUnlink);
      await host?.shutdown("failed");
      f.cleanup();
    }
  },
);

it("a turn handed to a refused activation is given back for the next one", async () => {
  const f = fixture();
  // Short enough that a turn never given back fails the second wait instead of the test deadline.
  const registry = new PluginGenerationRegistry(1000);
  try {
    const approved = f.input();
    const item = approved.packages[0];
    if (!item) throw new Error("Expected a selected package");
    const generations = {
      registry,
      bindings: () => [],
      stateIdentity: () => join(f.root, "state"),
    };
    await expect(
      activateLocalGraph(f.store, {
        ...approved,
        generations,
        packages: [{ ...item, approvalReceipt: "missing" }],
        held: await registry.waitActivation(),
      }),
    ).rejects.toThrow("approval");
    const allowed = await activateLocalGraph(f.store, {
      ...approved,
      generations,
      held: await registry.waitActivation(),
    });
    expect(registry.current().graph.revision).toBe(allowed.graph.revision);
    registry.holdActivation()();
  } finally {
    f.cleanup();
  }
});
