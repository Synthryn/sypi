import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/plugin.ts";
import { installForRun } from "../../../../apps/sypi/src/cli/plugin-run.ts";
import { archiveOf } from "../../../../apps/sypi/src/runtime/extensions-artifact.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../apps/sypi/src/runtime/extensions.ts";
import { parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { harness } from "./support.ts";

const shipped = JSON.parse(
  readFileSync(new URL("../../../../plugins/keep-awake/sypi-plugin.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

/** A built plugin folder as an author has it: an indented manifest and no archive. */
function pluginFolder(root: string, manifest: Record<string, unknown> = shipped): string {
  const folder = join(root, "plugin");
  mkdirSync(join(folder, "dist"), { recursive: true });
  writeFileSync(join(folder, "sypi-plugin.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ files: ["dist/main.js"] }));
  writeFileSync(join(folder, "dist/main.js"), "export {};\n");
  return folder;
}

it("checks a folder, listing its machine use, and names a bad field", async () => {
  await withShortStateDirectory("sypi-check-", async (root) => {
    const h = harness();
    expect(await run(["check", pluginFolder(root)], h)).toBe(0);
    expect(h.text()).toContain("Starts programs: /usr/bin/caffeinate on macOS");
    expect(await run(["check", pluginFolder(root, { ...shipped, displayName: 3 })], h)).toBe(1);
    expect(h.stderr.join("")).toContain('"displayName"');
  });
});

it("refuses a folder that could not run here", async () => {
  await withShortStateDirectory("sypi-check-bad-", async (root) => {
    const refusal = async (manifest?: Record<string, unknown>, files = ["dist/main.js"]) => {
      const h = harness();
      const folder = pluginFolder(root, manifest);
      writeFileSync(join(folder, "package.json"), JSON.stringify({ files }));
      expect(await run(["check", folder], h)).toBe(1);
      return h.stderr.join("");
    };
    expect(await refusal(shipped, [])).toContain("entry file: dist/main.js");
    const node = (args: string[]) => ({
      ...shipped,
      entry: { kind: "process", command: "node", args },
    });
    expect(await refusal(node(["dist"]))).toContain("entry file: dist");
    expect(await refusal(node([]))).toContain("entry.args");
    expect(await refusal(node(["--inspect", "dist/main.js"]))).toContain("entry.args");
    expect(await refusal({ ...shipped, platforms: ["plan9-mips"] })).toContain("platform");
    expect(await refusal({ ...shipped, hostProtocol: "9.x" })).toContain("host-compatibility");
    expect(
      await refusal({ ...shipped, machineUse: { programs: ["safe\u202Eexe.live"] } }),
    ).toContain("machineUse.programs");

    mkdirSync(join(root, "private"));
    writeFileSync(join(root, "private/secret"), "secret");
    symlinkSync(join(root, "private"), join(root, "plugin/linked"));
    expect(await refusal(shipped, ["dist/main.js", "linked/secret"])).toContain("through a link");
  });
});

it("never takes a project folder for the catalog plugin of the same name", async () => {
  await withShortStateDirectory("sypi-shadow-", async (root) => {
    pluginFolder(root);
    const targets: unknown[] = [];
    const base = inMemoryExtensions({});
    const extensions = {
      ...base,
      review: (target: Parameters<typeof base.review>[0]) => {
        targets.push(target);
        return base.review(target);
      },
    };
    const h = harness();
    const io = {
      ...h,
      cwd: root,
      extensions: () => Promise.resolve({ source: extensions, close: () => Promise.resolve() }),
    };
    expect(await run(["install", "plugin"], io)).toBe(1);
    expect(h.stderr.join("")).toContain("./plugin");
    await run(["install", "./plugin"], io);
    expect(targets).toEqual([
      { kind: "catalog", id: "plugin" },
      { kind: "path", path: join(root, "plugin") },
    ]);
  });
});

it("the runtime reviews a packed folder, and refuses one that asks for a later SyPi", async () => {
  await withShortStateDirectory("sypi-pack-test-", async (root) => {
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    mkdirSync(join(root, "state"), { mode: 0o700 });
    const app = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory: workspace,
    });
    const connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "pack-test",
    });
    const plugins = createPluginClient(connection, portableContributionMode);
    const review = async (manifest?: Record<string, unknown>) => {
      const archive = archiveOf({ kind: "path", path: pluginFolder(root, manifest) }, undefined);
      try {
        return await plugins.reviewPlugin(archive.path, archive.sha256);
      } finally {
        rmSync(dirname(archive.path), { recursive: true, force: true });
      }
    };
    try {
      expect((await review()).binding.manifest.identity.id).toBe("keep-awake");
      // The running version is a pre-release, which must not make every range fail.
      expect((await review({ ...shipped, engines: { sypi: ">=0.0.1" } })).label).toBeTruthy();
      await expect(review({ ...shipped, engines: { sypi: ">=99.0.0" } })).rejects.toThrow(
        /needs SyPi >=99\.0\.0 .*this is SyPi \d/u,
      );
    } finally {
      await connection.close();
      await app.close();
    }
  });
});

const details: ExtensionDetails = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  description: "A demo",
  permissions: { mode: "required", capabilities: [] },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

const io = (answer: string) => ({
  out: () => {},
  err: () => {},
  ask: () => Promise.resolve(answer),
  interactive: true,
});

it("runs a --plugin-dir folder only when approved, and removes it afterwards", async () => {
  const source = inMemoryExtensions({ "/demo": details });
  const connect = () => Promise.resolve({ extensions: source, close: () => Promise.resolve() });
  const installed = async () => {
    const listing = await source.list();
    return listing.ok ? listing.installed.map((item) => item.id) : [];
  };
  await expect(installForRun(["/demo"], connect, io(""))).rejects.toThrow("not approved");
  expect(await installed()).toEqual([]);
  const remove = await installForRun(["/demo"], connect, io("y"));
  expect(await installed()).toEqual(["demo"]);
  await expect(installForRun(["/demo"], connect, io("y"))).rejects.toThrow("already installed");
  expect(await installed()).toEqual(["demo"]);
  await remove();
  expect(await installed()).toEqual([]);
});

it("removes the folder's own package, not the person's plugin with the same id", async () => {
  const base = inMemoryExtensions({ "/demo": { ...details, origin: "local:folder" } });
  const removals: unknown[] = [];
  const source = {
    ...base,
    remove: (...call: Parameters<typeof base.remove>) => {
      removals.push(call);
      return base.remove(...call);
    },
  };
  const connect = () => Promise.resolve({ extensions: source, close: () => Promise.resolve() });
  await (
    await installForRun(["/demo"], connect, io("y"))
  )();
  expect(removals).toEqual([["demo", { origin: "local:folder" }]]);
});

it("refuses a folder whose id another plugin has, whatever origin that one has", async () => {
  const base = inMemoryExtensions({ "/demo": details, "/other": details });
  const first = await base.review({ kind: "path", path: "/other" });
  if (!first.ok) throw new Error(first.reason);
  await base.install(first.review.token);
  const source: ExtensionsSource = {
    ...base,
    // The runtime reports an installed version only for the same origin.
    review: async (target) => {
      const reviewed = await base.review(target);
      if (!reviewed.ok) return reviewed;
      return { ...reviewed, review: { ...reviewed.review, installedVersion: undefined } };
    },
  };
  const connect = () => Promise.resolve({ extensions: source, close: () => Promise.resolve() });
  await expect(installForRun(["/demo"], connect, io("y"))).rejects.toThrow("already installed");
  const listing = await base.list();
  expect(listing.ok && listing.installed.map((item) => item.id)).toEqual(["demo"]);
});

it("removes a plugin whose install failed after it was stored", async () => {
  const base = inMemoryExtensions({ "/demo": details });
  const source: ExtensionsSource = {
    ...base,
    install: async (token) => {
      await base.install(token);
      return { ok: false, reason: "refresh failed" };
    },
  };
  const connect = () => Promise.resolve({ extensions: source, close: () => Promise.resolve() });
  await expect(installForRun(["/demo"], connect, io("y"))).rejects.toThrow("refresh failed");
  const listing = await base.list();
  expect(listing.ok && listing.installed).toEqual([]);
});

it("a runtime that stopped answering does not hold the end of the run", async () => {
  const source = inMemoryExtensions({ "/demo": details });
  let frozen = false;
  const connect = () =>
    frozen
      ? new Promise<never>(() => {})
      : Promise.resolve({ extensions: source, close: () => Promise.resolve() });
  const errors: string[] = [];
  const drop = await installForRun(["/demo"], connect, {
    ...io("y"),
    err: (text: string) => void errors.push(text),
  });
  frozen = true;
  vi.useFakeTimers();
  try {
    const ended = drop();
    await vi.advanceTimersByTimeAsync(5_000);
    await ended;
  } finally {
    vi.useRealTimers();
  }
  expect(errors.join("")).toContain("demo may still be installed");
});

it("takes a --plugin-dir SDK folder as a plugin, not as a bundle", async () => {
  await withShortStateDirectory("sypi-dir-", async (root) => {
    const folder = pluginFolder(root);
    const args = parseArguments(["--plugin-dir", folder]);
    expect(args.pluginFolders).toEqual([folder]);
    expect(args.overrides).toEqual([]);
  });
});
