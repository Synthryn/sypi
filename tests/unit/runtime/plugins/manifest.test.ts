import { existsSync, type BigIntStats, type Mode, type PathLike, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  open as openFile,
  rename,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  supportedRange,
  versionSatisfies,
} from "../../../../packages/runtime/src/plugins/manifest-values.ts";
import type {
  PluginManifest,
  PluginManifestIdentity,
} from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import {
  readPluginManifestImpact,
  type PluginManifestQualificationInput,
} from "../../../../packages/runtime/src/plugins/manifest.ts";

const openInterception = vi.hoisted(() => ({
  path: undefined as string | undefined,
  rootPath: undefined as string | undefined,
  beforeOpen: undefined as (() => Promise<void>) | undefined,
  beforeRootStat: undefined as (() => Promise<void>) | undefined,
  afterOpen: undefined as (() => Promise<void>) | undefined,
  reads: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<{
    open: (path: PathLike, flags?: string | number, mode?: Mode) => Promise<FileHandle>;
    lstat: (path: PathLike, options: { bigint: true }) => Promise<BigIntStats>;
  }>();
  return {
    ...actual,
    lstat: async (path: PathLike, options: { bigint: true }) => {
      const info = await actual.lstat(path, options);
      if (typeof path === "string" && path === openInterception.rootPath) {
        const beforeRootStat = openInterception.beforeRootStat;
        if (beforeRootStat !== undefined) {
          openInterception.beforeRootStat = undefined;
          await beforeRootStat();
        }
      }
      return info;
    },
    open: async (path: PathLike, flags: string | number, mode?: Mode) => {
      const intercept =
        typeof path === "string" && path === openInterception.path && typeof flags === "number";
      if (intercept && openInterception.beforeOpen !== undefined) {
        const beforeOpen = openInterception.beforeOpen;
        openInterception.beforeOpen = undefined;
        await beforeOpen();
      }
      const handle = await actual.open(path, flags, mode);
      if (!intercept) return handle;
      if (openInterception.afterOpen !== undefined) {
        const afterOpen = openInterception.afterOpen;
        openInterception.afterOpen = undefined;
        await afterOpen();
      }
      return new Proxy(handle, {
        get(target, property, receiver) {
          if (property === "read") {
            return (...args: Parameters<typeof target.read>) => {
              openInterception.reads += 1;
              return target.read(...args);
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

function identity(id: string, digest = "a"): PluginManifestIdentity {
  return {
    origin: "https://plugins.example",
    id,
    version: "1.0.0",
    digest: `sha256:${digest.repeat(64)}`,
  };
}

function manifest(
  id: string,
  dependencies: readonly PluginManifestIdentity[] = [],
  options: {
    contextBytes?: PluginManifest["impact"]["contextBytes"];
    tokens?: PluginManifest["impact"]["tokens"];
  } = {},
): PluginManifest {
  return {
    manifestVersion: 1,
    identity: identity(id),
    hostProtocol: "^1.0.0",
    platforms: ["darwin-arm64"],
    dependencies,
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
      modelCalls: { beforeInvocation: "none", afterInvocation: "workflow-dependent" },
      contextBytes: options.contextBytes ?? { status: "unknown" },
      tokens: options.tokens ?? { status: "unknown" },
    },
  };
}

async function writeManifests(
  root: string,
  files: readonly { readonly path: string; readonly value: PluginManifest | string }[],
): Promise<void> {
  for (const file of files) {
    const path = join(root, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof file.value === "string" ? file.value : JSON.stringify(file.value));
  }
}

function read(
  root: string,
  manifestPaths: readonly string[],
  requested: readonly PluginManifestIdentity[],
  qualification?: PluginManifestQualificationInput,
) {
  return readPluginManifestImpact({
    rootDirectory: root,
    manifestPaths,
    requested,
    ...(qualification === undefined ? {} : { qualification }),
  });
}

function barrier(): { readonly promise: Promise<void>; readonly release: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, release: () => resolve() };
}

it("executable manifest must declare permissions or inheritance", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-plugin-permissions-"));
  const selected = {
    ...manifest("executable"),
    entry: { kind: "process" as const, command: "worker", args: [] },
  };
  const disclose = async (value: unknown) => {
    await writeFile(join(root, "plugin.json"), JSON.stringify(value));
    return read(root, ["plugin.json"], [selected.identity]);
  };
  try {
    expect((await disclose(selected)).status).toBe("disclosed");
    const { requestedCapabilities: omitted, ...missing } = selected;
    expect(omitted).toEqual([]);
    expect(await disclose(missing)).toEqual({ status: "rejected", reason: "invalid-metadata" });
    expect(
      (
        await disclose({
          ...selected,
          requestedCapabilities: ["process"],
          permissionMode: "inherit-profile",
        })
      ).status,
    ).toBe("rejected");
    expect(
      (
        await disclose({
          ...selected,
          requestedCapabilities: ["process", "process"],
        })
      ).status,
    ).toBe("rejected");
    const inherited = await disclose({ ...selected, permissionMode: "inherit-profile" });
    expect(inherited.status).toBe("disclosed");
    if (inherited.status !== "disclosed") throw new Error("Expected inherited permissions");
    expect(inherited.manifests[0]?.permissionMode).toBe("inherit-profile");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("private manifest pins reject malformed version suffixes", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-private-plugin-versions-"));
  try {
    const sentinel = join(root, "entry-ran");
    const processEntry = join(root, "entry.mjs");
    await writeFile(
      processEntry,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(sentinel)}, "ran");`,
    );

    const cases = [
      { version: "1.0.0", valid: true },
      { version: "1.0.0-alpha.1", valid: true },
      { version: "1.0.0-alpha-beta", valid: true },
      { version: "1.0.0-alpha2", valid: true },
      { version: "1.0.0-alpha.1+build.001", valid: true },
      { version: "1.0.0-alpha..1", valid: false },
      { version: "1.0.0+build..1", valid: false },
      { version: "1.0.0-01", valid: false },
      { version: "1.0.0-alpha.01", valid: false },
    ] as const;
    const paths = ["metadata/plugin.json", "metadata/dependency.json"] as const;
    const outcomes: {
      readonly valid: boolean;
      readonly version: string;
      readonly root: Awaited<ReturnType<typeof read>>;
      readonly dependency: Awaited<ReturnType<typeof read>>;
    }[] = [];

    for (const [index, { version, valid }] of cases.entries()) {
      const pluginIdentity = { ...identity(`plugin-${index}`), version };
      const dependencyIdentity = { ...identity(`dependency-${index}`), version };
      const plugin: PluginManifest = {
        ...manifest(pluginIdentity.id, [dependencyIdentity]),
        identity: pluginIdentity,
        entry: { kind: "process", command: process.execPath, args: [processEntry] },
      };
      const dependency: PluginManifest = {
        ...manifest(dependencyIdentity.id),
        identity: dependencyIdentity,
      };
      await writeManifests(root, [
        { path: paths[0], value: plugin },
        { path: paths[1], value: dependency },
      ]);
      const rootDisclosure = await read(root, paths, [pluginIdentity]);

      const malformedDependencyIdentity = { ...dependencyIdentity, id: `malformed-${index}` };
      const dependentRoot: PluginManifest = {
        ...manifest(`valid-root-${index}`, [malformedDependencyIdentity]),
        entry: { kind: "process", command: process.execPath, args: [processEntry] },
      };
      const malformedDependency: PluginManifest = {
        ...manifest(malformedDependencyIdentity.id),
        identity: malformedDependencyIdentity,
      };
      await writeManifests(root, [
        { path: paths[0], value: dependentRoot },
        { path: paths[1], value: malformedDependency },
      ]);
      const dependencyDisclosure = await read(root, paths, [dependentRoot.identity]);
      outcomes.push({ valid, version, root: rootDisclosure, dependency: dependencyDisclosure });
    }

    expect(
      outcomes.map(({ root: plugin, dependency }) => [plugin.status, dependency.status]),
    ).toEqual(
      cases.map(({ valid }) => (valid ? ["disclosed", "disclosed"] : ["rejected", "rejected"])),
    );
    expect(
      outcomes.map(({ root: plugin }) =>
        plugin.status === "rejected" ? plugin.reason : undefined,
      ),
    ).toEqual(cases.map(({ valid }) => (valid ? undefined : "invalid-metadata")));
    expect(
      outcomes.map(({ dependency }) =>
        dependency.status === "rejected" ? dependency.reason : undefined,
      ),
    ).toEqual(cases.map(({ valid }) => (valid ? undefined : "invalid-metadata")));
    expect(
      outcomes.flatMap(({ root: plugin, valid }) =>
        valid && plugin.status === "disclosed"
          ? plugin.manifests.map(({ identity: item }) => item.version)
          : [],
      ),
    ).toEqual(cases.filter(({ valid }) => valid).flatMap(({ version }) => [version, version]));
    expect(existsSync(sentinel)).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("private manifests disclose pinned dependency impact without executing code", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-private-manifests-"));
  try {
    const sentinel = join(root, "entry-ran");
    const processEntry = join(root, "entry.mjs");
    await writeFile(
      processEntry,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(sentinel)}, "ran");`,
    );

    const shared = manifest("shared");
    const left = manifest("left", [shared.identity], {
      contextBytes: { status: "estimated", value: 12 },
      tokens: { status: "estimated", value: 3 },
    });
    const right = manifest("right", [shared.identity], {
      contextBytes: { status: "measured", value: 100 },
      tokens: { status: "measured", value: 7 },
    });
    const rootManifest: PluginManifest = {
      ...manifest("root", [left.identity, right.identity, shared.identity], {
        contextBytes: { status: "estimated", value: 5 },
        tokens: { status: "estimated", value: 2 },
      }),
      entry: { kind: "process", command: process.execPath, args: [processEntry] },
      runtimes: [{ kind: "node", range: "22.x", managed: true }],
      commands: [{ id: "start", name: "start", description: "Start the declared process" }],
      impact: {
        ...manifest("root").impact,
        contextBytes: { status: "estimated", value: 5 },
        tokens: { status: "estimated", value: 2 },
      },
    };

    await writeManifests(root, [
      { path: "metadata/shared.json", value: `${JSON.stringify(shared)}\n` },
      { path: "metadata/left.json", value: left },
      { path: "metadata/right.json", value: right },
      { path: "metadata/root.json", value: rootManifest },
    ]);

    const manifestPaths = [
      "metadata/shared.json",
      "metadata/left.json",
      "metadata/right.json",
      "metadata/root.json",
    ];
    const unqualified = await read(root, manifestPaths, [rootManifest.identity]);
    expect(unqualified.status).toBe("disclosed");
    if (unqualified.status !== "disclosed")
      throw new Error(`disclosure rejected: ${unqualified.reason}`);
    expect(unqualified.qualification).toEqual({
      status: "unqualified",
      missing: ["hostProtocol", "platform", "runtime:node"],
    });
    expect(
      unqualified.impact.plugins.filter(({ identity: item }) => item.id === "shared"),
    ).toHaveLength(1);
    expect(
      unqualified.manifests.find(({ identity: item }) => item.id === "right")?.impact.contextBytes,
    ).toEqual({ status: "measured", value: 100 });
    expect(unqualified.impact.contextBytes).toEqual({
      completeness: "incomplete",
      measuredSubtotal: 0,
      estimatedSubtotal: 117,
      unknownPlugins: [
        {
          namespace: shared.identity.origin,
          id: shared.identity.id,
          version: shared.identity.version,
          digest: shared.identity.digest,
        },
      ],
    });
    expect(unqualified.impact.tokens).toEqual({
      completeness: "incomplete",
      measuredSubtotal: 0,
      estimatedSubtotal: 12,
      unknownPlugins: [
        {
          namespace: shared.identity.origin,
          id: shared.identity.id,
          version: shared.identity.version,
          digest: shared.identity.digest,
        },
      ],
    });
    expect(unqualified.manifests.map(({ identity: item }) => item.id)).toEqual([
      "left",
      "right",
      "root",
      "shared",
    ]);
    expect(unqualified.manifests.find(({ identity: item }) => item.id === "root")?.entry).toEqual(
      rootManifest.entry,
    );
    expect(Object.isFrozen(unqualified.manifests)).toBe(true);
    expect(Object.isFrozen(unqualified.manifests[0]?.identity)).toBe(true);
    expect(existsSync(sentinel)).toBe(false);

    const qualified = await read(root, manifestPaths, [rootManifest.identity], {
      hostProtocol: "1.0.0",
      platform: "darwin-arm64",
      runtimes: { node: "22.23.2" },
    });
    expect(qualified.status).toBe("disclosed");
    if (qualified.status !== "disclosed")
      throw new Error(`disclosure rejected: ${qualified.reason}`);
    expect(qualified.qualification).toEqual({ status: "matched-supplied-inputs" });

    const guardedRoot = join(root, "guarded-root");
    const guardedDirectory = join(guardedRoot, "plugins");
    const movedDirectory = join(guardedRoot, "plugins-checked");
    const outsideDirectory = join(root, "outside-root");
    await mkdir(guardedDirectory, { recursive: true });
    await mkdir(outsideDirectory, { recursive: true });
    const guardedManifest = manifest("guarded");
    await writeManifests(guardedRoot, [{ path: "plugins/manifest.json", value: guardedManifest }]);
    await link(join(guardedDirectory, "manifest.json"), join(outsideDirectory, "manifest.json"));

    const reachedOpen = barrier();
    const resumeOpen = barrier();
    openInterception.path = await realpath(join(guardedDirectory, "manifest.json"));
    openInterception.reads = 0;
    openInterception.beforeOpen = async () => {
      reachedOpen.release();
      await resumeOpen.promise;
    };
    const substitutedRead = read(
      guardedRoot,
      ["plugins/manifest.json"],
      [guardedManifest.identity],
    );
    let directoryMoved = false;
    let symlinkPlaced = false;
    try {
      const opened = await Promise.race([
        reachedOpen.promise.then(() => true),
        substitutedRead.then(() => false),
      ]);
      expect(opened).toBe(true);
      await rename(guardedDirectory, movedDirectory);
      directoryMoved = true;
      await symlink(outsideDirectory, guardedDirectory, "dir");
      symlinkPlaced = true;
      resumeOpen.release();
      expect(await substitutedRead).toEqual({ status: "rejected", reason: "unsafe-path" });
      expect(openInterception.reads).toBe(0);
    } finally {
      resumeOpen.release();
      await substitutedRead;
      openInterception.beforeOpen = undefined;
      openInterception.path = undefined;
      if (symlinkPlaced) await unlink(guardedDirectory);
      if (directoryMoved) await rename(movedDirectory, guardedDirectory);
    }

    const selectedParent = join(root, "selected-parent");
    const movedParent = join(root, "selected-parent-checked");
    const outsideParent = join(root, "outside-parent");
    const anchoredRoot = join(selectedParent, "manifest-root");
    const outsideRoot = join(outsideParent, "manifest-root");
    const anchoredManifest = manifest("anchored-root");
    const anchoredManifestPath = "metadata/manifest.json";
    await writeManifests(anchoredRoot, [{ path: anchoredManifestPath, value: anchoredManifest }]);
    await mkdir(join(outsideRoot, dirname(anchoredManifestPath)), { recursive: true });
    await link(join(anchoredRoot, anchoredManifestPath), join(outsideRoot, anchoredManifestPath));
    const anchoredControl = await read(
      anchoredRoot,
      [anchoredManifestPath],
      [anchoredManifest.identity],
    );
    expect(anchoredControl.status).toBe("disclosed");

    const rootStatEntered = barrier();
    const resumeRootStat = barrier();
    openInterception.rootPath = await realpath(anchoredRoot);
    openInterception.path = await realpath(join(anchoredRoot, anchoredManifestPath));
    openInterception.reads = 0;
    openInterception.beforeRootStat = async () => {
      rootStatEntered.release();
      await resumeRootStat.promise;
    };
    const replacedRootRead = read(
      anchoredRoot,
      [anchoredManifestPath],
      [anchoredManifest.identity],
    );
    let parentMoved = false;
    let rootSymlinkPlaced = false;
    try {
      const captured = await Promise.race([
        rootStatEntered.promise.then(() => true),
        replacedRootRead.then(() => false),
      ]);
      expect(captured).toBe(true);
      await rename(selectedParent, movedParent);
      parentMoved = true;
      await symlink(outsideParent, selectedParent, "dir");
      rootSymlinkPlaced = true;
      resumeRootStat.release();
      expect(await replacedRootRead).toEqual({ status: "rejected", reason: "unsafe-path" });
      expect(openInterception.reads).toBe(0);
    } finally {
      resumeRootStat.release();
      await replacedRootRead;
      openInterception.beforeRootStat = undefined;
      openInterception.rootPath = undefined;
      openInterception.path = undefined;
      if (rootSymlinkPlaced) await unlink(selectedParent);
      if (parentMoved) await rename(movedParent, selectedParent);
    }

    const fifoRoot = join(root, "fifo-root");
    const fifoManifest = manifest("fifo-control");
    const regularManifestPath = "metadata/regular.json";
    await writeManifests(fifoRoot, [{ path: regularManifestPath, value: fifoManifest }]);
    const regularControl = await read(fifoRoot, [regularManifestPath], [fifoManifest.identity]);
    expect(regularControl.status).toBe("disclosed");
    const fifoPath = join(fifoRoot, "metadata/fifo.json");
    const fifoCreation = spawnSync("/usr/bin/mkfifo", [fifoPath], {
      encoding: "utf8",
      timeout: 1_000,
    });
    expect(fifoCreation.error).toBeUndefined();
    expect(fifoCreation.status).toBe(0);
    openInterception.path = await realpath(fifoPath);
    openInterception.reads = 0;
    const enteringFifoOpen = barrier();
    const resumeFifoOpen = barrier();
    const openedFifo = barrier();
    const resumeFifoHandle = barrier();
    openInterception.beforeOpen = async () => {
      enteringFifoOpen.release();
      await resumeFifoOpen.promise;
    };
    openInterception.afterOpen = async () => {
      openedFifo.release();
      await resumeFifoHandle.promise;
    };
    const fifoRead = read(fifoRoot, ["metadata/fifo.json"], [fifoManifest.identity]);
    let attemptedOpen = false;
    let writer: Awaited<ReturnType<typeof openFile>> | undefined;
    let writerPromise: Promise<Awaited<ReturnType<typeof openFile>>> | undefined;
    try {
      attemptedOpen = await Promise.race([
        enteringFifoOpen.promise.then(() => true),
        fifoRead.then(() => false),
      ]);
      if (attemptedOpen) {
        writerPromise = openFile(fifoPath, "w");
        resumeFifoOpen.release();
        writer = await writerPromise;
        await openedFifo.promise;
        await writer.writeFile(JSON.stringify(fifoManifest));
        await writer.close();
        writer = undefined;
        writerPromise = undefined;
        resumeFifoHandle.release();
      }
      expect(await fifoRead).toEqual({ status: "rejected", reason: "unsafe-path" });
      expect(attemptedOpen).toBe(false);
      expect(openInterception.reads).toBe(0);
    } finally {
      resumeFifoOpen.release();
      resumeFifoHandle.release();
      openInterception.beforeOpen = undefined;
      openInterception.afterOpen = undefined;
      if (writerPromise !== undefined && writer === undefined && attemptedOpen) {
        writer = await writerPromise;
      }
      if (writer !== undefined) await writer.close();
      await fifoRead;
      openInterception.path = undefined;
    }

    expect(await read(root, ["../outside.json"], [rootManifest.identity])).toEqual({
      status: "rejected",
      reason: "unsafe-path",
    });

    expect(
      await read(root, manifestPaths, [rootManifest.identity], {
        hostProtocol: "2.0.0",
        platform: "darwin-arm64",
        runtimes: { node: "22.23.2" },
      }),
    ).toEqual({ status: "rejected", reason: "unsupported-host-compatibility" });
    expect(
      await read(root, manifestPaths, [rootManifest.identity], {
        hostProtocol: "1.0.0",
        platform: "linux-x64",
        runtimes: { node: "22.23.2" },
      }),
    ).toEqual({ status: "rejected", reason: "unsupported-platform" });
    expect(
      await read(root, manifestPaths, [rootManifest.identity], {
        hostProtocol: "1.0.0",
        platform: "darwin-arm64",
        runtimes: { node: "24.0.0" },
      }),
    ).toEqual({ status: "rejected", reason: "unsupported-runtime" });

    const mismatchedRoot = manifest("root", [identity("shared", "b")]);
    await writeManifests(root, [{ path: "metadata/mismatch.json", value: mismatchedRoot }]);
    expect(
      await read(
        root,
        ["metadata/shared.json", "metadata/mismatch.json"],
        [mismatchedRoot.identity],
      ),
    ).toEqual({ status: "rejected", reason: "identity-mismatch" });

    await writeManifests(root, [
      {
        path: "metadata/unknown-authority.json",
        value: JSON.stringify({ ...shared, grants: ["model.request"] }),
      },
    ]);
    expect(await read(root, ["metadata/unknown-authority.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "invalid-metadata",
    });

    await writeManifests(root, [
      {
        path: "metadata/duplicate-key.json",
        value: JSON.stringify(shared).replace(
          '"manifestVersion":1',
          '"manifestVersion":1,"manifestVersion":1',
        ),
      },
    ]);
    expect(await read(root, ["metadata/duplicate-key.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "invalid-metadata",
    });

    const unsupported = { ...shared, manifestVersion: 2 };
    await writeManifests(root, [
      { path: "metadata/unsupported.json", value: JSON.stringify(unsupported) },
    ]);
    expect(await read(root, ["metadata/unsupported.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "unsupported-manifest-version",
    });

    const cycleA = manifest("cycle-a", [identity("cycle-b")]);
    const cycleB = manifest("cycle-b", [identity("cycle-a")]);
    await writeManifests(root, [
      { path: "metadata/cycle-a.json", value: cycleA },
      { path: "metadata/cycle-b.json", value: cycleB },
    ]);
    expect(
      await read(root, ["metadata/cycle-a.json", "metadata/cycle-b.json"], [cycleA.identity]),
    ).toEqual({ status: "rejected", reason: "dependency-cycle" });

    const duplicateCommand = {
      ...shared,
      commands: [
        { id: "run", name: "first", description: "First declaration" },
        { id: "run", name: "second", description: "Duplicate declaration" },
      ],
    } satisfies PluginManifest;
    await writeManifests(root, [
      { path: "metadata/duplicate-command.json", value: duplicateCommand },
    ]);
    expect(await read(root, ["metadata/duplicate-command.json"], [shared.identity])).toEqual({
      status: "rejected",
      reason: "duplicate-command-id",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reads and discloses more plugins than the former 256-manifest limit", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-many-manifests-"));
  try {
    const manifests: PluginManifest[] = [];
    for (let index = 0; index < 300; index++) {
      manifests.push({
        ...manifest(
          `plugin-${index}`,
          manifests.slice(-4).map((previous) => previous.identity),
        ),
        commands: Array.from({ length: 15 }, (_, command) => ({
          id: `command-${command}`,
          name: `command ${command}`,
          description: "One of many",
        })),
      });
    }
    const files = manifests.map((value, index) => ({ path: `metadata/${index}.json`, value }));
    await writeManifests(root, files);

    const result = await read(
      root,
      files.map((file) => file.path),
      [(manifests.at(-1) as PluginManifest).identity],
    );
    expect(result).toMatchObject({ status: "disclosed" });
    expect(result.status === "disclosed" ? result.manifests : []).toHaveLength(300);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("accepts range alternatives, one per supported runtime line", () => {
  const range = "^22.22.3 || ^24.15.0 || ^26.0.0";
  expect(supportedRange(range)).toBe(true);
  expect(supportedRange("^22.22.3 || latest")).toBe(false);
  expect(
    ["22.22.3", "24.15.0", "26.1.0"].every((version) => versionSatisfies(range, version)),
  ).toBe(true);
  expect(
    ["22.22.2", "23.0.0", "24.14.1", "27.0.0"].some((version) => versionSatisfies(range, version)),
  ).toBe(false);
});
