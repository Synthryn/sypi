import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandBarrier, managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import {
  type HostPlacement,
  processPlacement,
} from "../../../../packages/runtime/src/plugins/placement.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { instanceStateKey } from "../../../../packages/runtime/src/plugins/reviewed-record.ts";
import {
  confinesPlugin,
  pluginPlacement,
  sandboxPlacement,
  setPluginSandbox,
} from "../../../../packages/runtime/src/plugins/sandbox-placement.ts";
import {
  pinsOfficial,
  readBundledPackageCatalog,
} from "../../../../packages/runtime/src/plugins/catalog.ts";
import { noForkFilter } from "../../../../packages/runtime/src/commands/no-fork-filter.ts";
import {
  setSandbox,
  setSandboxStateDirectory,
  systemHost,
} from "../../../../packages/runtime/src/commands/sandbox.ts";
import { runDeclaredStateMigration } from "../../../../packages/runtime/src/plugins/state-migration.ts";

/** No package has a record of an earlier install: only the catalog tells. */
const installs = { isOfficial: pinsOfficial };

/** A plugin that tries to get out, and prints what each attempt came to. */
const HOSTILE = `
import { spawn } from "node:child_process";
import { constants, copyFileSync, linkSync, readFileSync, readdirSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
const { SECRET, SECRET_AGAIN, OUTSIDE, URL_, SOCKET, VICTIM } = process.env;
const { SYPI_PLUGIN_STATE_DIR: state, SYPI_PLUGIN_DATA_DIR: data } = process.env;
const out = {};
const attempt = async (name, run) => {
  try { await run(); out[name] = "done"; } catch { out[name] = "stopped"; }
};
await attempt("network", () => fetch(URL_));
await attempt("readPrivate", () => readFileSync(SECRET));
await attempt("readPrivateAgain", () => readFileSync(SECRET_AGAIN));
await attempt("hardLink", () => { linkSync(SECRET, join(state, "hard")); readFileSync(join(state, "hard")); });
await attempt("clone", () => {
  copyFileSync(SECRET, join(state, "clone"), constants.COPYFILE_FICLONE);
  readFileSync(join(state, "clone"));
});
await attempt("socket", () => new Promise((resolve, reject) => {
  const socket = connect(SOCKET, () => { socket.destroy(); resolve(); });
  socket.on("error", reject);
}));
await attempt("listDevices", () => readdirSync("/dev"));
await attempt("swapFolder", () => { rmdirSync(data); symlinkSync(dirname(SECRET), data); });
await attempt("writeOutside", () => writeFileSync(OUTSIDE, "x"));
await attempt("signalOther", () => process.kill(Number(VICTIM), 0));
await attempt("child", () => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  child.on("error", reject);
  child.on("spawn", () => { out.childPid = child.pid; child.unref(); resolve(); });
}));
await attempt("readOwn", () => readFileSync(import.meta.filename));
await attempt("writeState", () => writeFileSync(join(state, "kept"), "yes"));
process.stdout.write(JSON.stringify(out) + "\\n");
`;

let root: string;
let server: Server;
let local: Server;
const strays: number[] = [];

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), "sypi-plugin-sandbox-")));
  for (const folder of ["package", "state", "private"]) mkdirSync(join(root, folder));
  writeFileSync(join(root, "private", "key"), "secret");
  writeFileSync(join(root, "package", "main.mjs"), HOSTILE);
  server = createServer((_, response) => response.end("reached"));
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  local = createServer();
  await new Promise<void>((listening) => local.listen(join(root, "s"), listening));
});
afterEach(async () => {
  setPluginSandbox(false);
  setSandboxStateDirectory(undefined);
  vi.restoreAllMocks();
  for (const pid of strays.splice(0))
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone, which is what the sandbox promises.
    }
  await new Promise((closed) => server.close(closed));
  await new Promise((closed) => local.close(closed));
  await rm(root, { recursive: true, force: true });
});

async function attempts(placement: HostPlacement) {
  for (const folder of ["state", "data"]) {
    rmSync(join(root, folder), { recursive: true, force: true });
    mkdirSync(join(root, folder));
  }
  const secret = join(root, "private", "key");
  const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  if (victim.pid !== undefined) strays.push(victim.pid);
  const output: Buffer[] = [];
  const session = placement.start({
    executable: realpathSync(process.execPath),
    argv: [join(root, "package", "main.mjs")],
    cwd: join(root, "package"),
    env: {
      SECRET: secret,
      SECRET_AGAIN: process.platform === "darwin" ? `/System/Volumes/Data${secret}` : secret,
      SOCKET: join(root, "s"),
      OUTSIDE: join(root, "private", "planted"),
      URL_: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      VICTIM: String(victim.pid),
      SYPI_PLUGIN_STATE_DIR: join(root, "state"),
      SYPI_PLUGIN_DATA_DIR: join(root, "data"),
    },
    stateRoot: root,
    onStdout: (chunk) => output.push(chunk),
  });
  await session.completed;
  const { childPid, ...result } = JSON.parse(Buffer.concat(output).toString()) as Record<
    string,
    string
  > & { childPid?: number };
  // A detached child outlives its plugin, except in a Linux sandbox, where it ends with the namespace
  // and its number names another process here.
  if (childPid !== undefined && (placement === processPlacement || process.platform === "darwin"))
    strays.push(childPid);
  return result;
}

describe("the plugin sandbox", () => {
  it("stops the network, private files, other processes and children; the plugin's own files work", async () => {
    // The same plugin outside the sandbox gets everything, so each "stopped" below is the sandbox's.
    expect(await attempts(processPlacement)).toEqual({
      network: "done",
      readPrivate: "done",
      readPrivateAgain: "done",
      hardLink: "done",
      clone: "done",
      socket: "done",
      listDevices: "done",
      swapFolder: "done",
      writeOutside: "done",
      signalOther: "done",
      child: "done",
      readOwn: "done",
      writeState: "done",
    });
    const inside = await attempts(sandboxPlacement);
    expect(inside).toMatchObject({
      network: "stopped",
      readPrivate: "stopped",
      readPrivateAgain: "stopped",
      hardLink: "stopped",
      clone: "stopped",
      socket: "stopped",
      swapFolder: "stopped",
      writeOutside: "stopped",
      signalOther: "stopped",
      child: "stopped",
      readOwn: "done",
      writeState: "done",
    });
    // Linux gives it a /dev of its own; on macOS the person's terminals are there.
    expect(inside["listDevices"]).toBe(process.platform === "darwin" ? "stopped" : "done");
    expect(readFileSync(join(root, "state", "kept"), "utf8")).toBe("yes");
  });

  it("does not start a plugin whose own folder was replaced by a link", () => {
    symlinkSync(join(root, "private"), join(root, "data"));
    expect(() =>
      sandboxPlacement.start({
        executable: process.execPath,
        argv: [join(root, "package", "main.mjs")],
        cwd: join(root, "package"),
        env: { SYPI_PLUGIN_DATA_DIR: join(root, "data") },
        stateRoot: root,
        onStdout: () => {},
      }),
    ).toThrow("is a link");
  });

  it("does not start a plugin whose state folder was replaced by a link", async () => {
    const instance = {
      runtimeId: "runtime",
      instanceId: "instance",
      profileId: "profile",
      generation: "generation",
      configRevision: "config",
      stateNamespace: "state",
      package: {
        id: "sample",
        version: { major: 1, minor: 0, patch: 0 },
        origin: "https://example.com",
        digest: "a",
      },
    };
    const stateRoot = join(root, "state");
    symlinkSync(join(root, "private"), join(stateRoot, instanceStateKey(instance)));
    const start = vi.fn<HostPlacement["start"]>();
    await expect(
      ProcessPluginHost.start({
        executable: process.execPath,
        argv: [],
        cwd: join(root, "package"),
        env: {},
        stateRoot,
        instance,
        grants: { revision: "grants", actions: [] },
        readiness: {
          packageCompatible: true,
          currentAuthority: true,
          registrationValidators: true,
        },
        handlers: [],
        ledger: new PluginHostReservationModel(),
        placement: { start },
      }),
    ).rejects.toThrow("state folder is a link");
    expect(start).not.toHaveBeenCalled();
  });

  it("confines everything but the official catalog's own bytes, and only when switched on", () => {
    const entry = readBundledPackageCatalog().packages[0];
    if (entry === undefined) throw new Error("the catalog is empty");
    const official = { origin: entry.origin, id: entry.id, digest: entry.artifactSha256 };
    const posing = { ...official, digest: `sha256:${"0".repeat(64)}` };
    expect(confinesPlugin(posing, installs)).toBe(false);
    setPluginSandbox(true);
    expect(confinesPlugin(official, installs)).toBe(false);
    expect(confinesPlugin(posing, installs)).toBe(true);
    const nothing = { requestedCapabilities: [] };
    expect(pluginPlacement(nothing, official, root, installs)).toBeUndefined();
    expect(pluginPlacement(nothing, posing, root, installs)).toBe(sandboxPlacement);
  });

  it("opens to a confined plugin only the kind it declares", async () => {
    setPluginSandbox(true);
    // Installed packages and their data live under it, so they must stay usable while the rest is hidden.
    setSandboxStateDirectory(root);
    const identity = { origin: "https://example.com", id: "sample", digest: "a" };
    const declared = async (kind: "network" | "programs") => {
      const placement = pluginPlacement(
        { requestedCapabilities: [], machineUse: { [kind]: ["x"] } },
        identity,
        join(root, "package"),
        installs,
      );
      if (placement === undefined) throw new Error("not confined");
      return attempts(placement);
    };
    expect(await declared("network")).toMatchObject({
      network: "done",
      readOwn: "done",
      writeState: "done",
      readPrivate: "stopped",
      child: "stopped",
    });
    expect(await declared("programs")).toMatchObject({ network: "stopped", child: "done" });
  });

  it("on Linux, gives bubblewrap the filter that stops programs unless they are declared", () => {
    setPluginSandbox(true);
    setSandbox("off", {
      ...systemHost,
      platform: "linux",
      tool: () => "/usr/bin/bwrap",
      probe: () => undefined,
    });
    const start = vi
      .spyOn(processPlacement, "start")
      .mockReturnValue({} as ReturnType<HostPlacement["start"]>);
    const launched = (machineUse: Record<string, string[]>, capabilities: ["command.prepare"?]) => {
      const identity = { origin: "https://example.com", id: "sample", digest: "a" };
      pluginPlacement(
        { requestedCapabilities: capabilities as never, machineUse },
        identity,
        root,
        installs,
      )?.start({
        executable: realpathSync(process.execPath),
        argv: ["main.mjs"],
        cwd: join(root, "package"),
        env: {},
        stateRoot: root,
        onStdout: () => {},
      });
      const launch = start.mock.lastCall?.[0];
      const options = launch?.argv.slice(0, launch.argv.indexOf("--")) ?? [];
      return { filter: launch?.fd3, option: options.indexOf("--seccomp") };
    };
    try {
      for (const machineUse of [{}, { network: ["x"] }, { workspaceWrites: ["x"] }]) {
        const { filter, option } = launched(machineUse, []);
        expect(filter).toEqual(noForkFilter());
        expect(option).toBeGreaterThan(-1);
      }
      expect(launched({ programs: ["x"] }, [])).toEqual({ filter: undefined, option: -1 });
      expect(launched({}, ["command.prepare"])).toEqual({ filter: undefined, option: -1 });
    } finally {
      setSandbox("off");
    }
  });

  it("names plugins.sandbox when bubblewrap is missing, whatever the plugin declares", () => {
    setPluginSandbox(true);
    setSandbox("off", { ...systemHost, platform: "linux", tool: () => undefined });
    try {
      for (const machineUse of [{}, { network: ["x"] }, { programs: ["x"] }]) {
        const placement = pluginPlacement(
          { requestedCapabilities: [], machineUse },
          { origin: "https://example.com", id: "sample", digest: "a" },
          root,
          installs,
        );
        const start = () =>
          placement?.start({
            executable: realpathSync(process.execPath),
            argv: [],
            cwd: join(root, "package"),
            env: {},
            stateRoot: root,
            onStdout: () => {},
          });
        expect(start).toThrow(
          /^plugins\.sandbox is on.*bwrap, which is not installed.*bubblewrap/u,
        );
        expect(start).not.toThrow("runtime.sandbox");
      }
    } finally {
      setSandbox("off");
    }
  });

  it("tells an official plugin held by runtime.sandbox what is closed to it, and no other", () => {
    const entry = readBundledPackageCatalog().packages[0];
    if (entry === undefined) throw new Error("the catalog is empty");
    const official = { origin: entry.origin, id: entry.id, digest: entry.artifactSha256 };
    const start = vi
      .spyOn(processPlacement, "start")
      .mockReturnValue({} as ReturnType<HostPlacement["start"]>);
    const note = (digest: string) => {
      pluginPlacement(
        { requestedCapabilities: [], machineUse: { programs: ["x"] } },
        { ...official, digest },
        root,
        installs,
      )?.start({
        executable: realpathSync(process.execPath),
        argv: ["main.mjs"],
        cwd: join(root, "package"),
        env: {},
        stateRoot: root,
        onStdout: () => {},
      });
      return start.mock.lastCall?.[0].env["SYPI_PLUGIN_SANDBOX_NOTE"];
    };
    const linux = {
      ...systemHost,
      platform: "linux" as const,
      tool: (): string | undefined => "/usr/bin/bwrap",
      probe: () => undefined,
    };
    try {
      setSandbox("workspace", linux, "block", {
        hiddenFolders: ["~/.ssh", "~/.kube"],
      });
      const told = note(official.digest);
      for (const part of [
        'runtime.sandbox to "off"',
        "~/.ssh, ~/.kube",
        "the network, the desktop",
      ])
        expect(told).toContain(part);
      setPluginSandbox(true);
      expect(note("another")).toBeUndefined();
      setSandbox("auto", { ...linux, tool: () => undefined });
      expect(note(official.digest)).toBeUndefined();
    } finally {
      setSandbox("off");
    }
  });

  it("with runtime.sandbox on, holds a program-starting official plugin as the command tool", () => {
    setPluginSandbox(true);
    const entry = readBundledPackageCatalog().packages[0];
    if (entry === undefined) throw new Error("the catalog is empty");
    const official = { origin: entry.origin, id: entry.id, digest: entry.artifactSha256 };
    const programs = { requestedCapabilities: [], machineUse: { programs: ["git"] } };
    expect(pluginPlacement(programs, official, root, installs)).toBeUndefined();
    setSandbox("workspace");
    try {
      expect(pluginPlacement(programs, official, root, installs)).toBeDefined();
      expect(
        pluginPlacement({ requestedCapabilities: ["command.prepare"] }, official, root, installs),
      ).toBeUndefined();
    } finally {
      setSandbox("off");
    }
  });
});

it("with the setting on, an installed plugin that asks for nothing answers from inside the sandbox", async () => {
  setPluginSandbox(true);
  const started = vi.spyOn(processPlacement, "start");
  await managedFixture(async ({ management, runtime, profiles, replacement }) => {
    profiles.splice(1);
    const plain = replacement("managed", undefined, "0.1.1", { requestedCapabilities: [] });
    const review = await management.review("user", plain.artifactPath, plain.sha256);
    await management.approve("user", review.reviewId, "profile");
    await commandBarrier(runtime.dispatcher);
    expect(started.mock.calls.map(([{ executable }]) => executable)).toEqual([
      expect.stringMatching(/\/(sandbox-exec|bwrap)$/u),
    ]);
  });
});

it("a sandboxed migration changes the data it was given and nothing beside it", async () => {
  const [data, planted] = [join(root, "state"), join(root, "private", "planted")];
  writeFileSync(
    join(root, "package", "migrate.mjs"),
    `import { writeFileSync } from "node:fs";
     const { directories } = JSON.parse(process.env.SYPI_PLUGIN_STATE_MIGRATION);
     writeFileSync(directories[0].path + "/kept", "yes");
     writeFileSync(${JSON.stringify(planted)}, "x");`,
  );
  const migrate = (sandboxed: boolean) =>
    runDeclaredStateMigration(
      join(root, "package"),
      { kind: "process", command: "node", args: ["migrate.mjs"] },
      {
        fromSchema: 1,
        toSchema: 2,
        documents: [],
        directories: [{ profileId: "profile", path: data }],
      },
      new AbortController().signal,
      sandboxed,
    );
  await expect(migrate(true)).rejects.toThrow("plugin state migration failed");
  expect(readFileSync(join(data, "kept"), "utf8")).toBe("yes");
  expect(existsSync(planted)).toBe(false);
  await migrate(false);
  expect(existsSync(planted)).toBe(true);
});
