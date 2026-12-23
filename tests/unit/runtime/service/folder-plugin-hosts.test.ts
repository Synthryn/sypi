import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { fixture } from "./isolated-child.fixture.ts";

type Host = { workspace: string | undefined; stopping: boolean; stopped: boolean };

/** Records every plugin host the runtime starts, with the folder it was told, and when it stops. */
function watchHosts(hold?: (host: Host) => Promise<void> | undefined) {
  const hosts: Host[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const host = await real(input);
    const seen: Host = {
      workspace: input.env?.["SYPI_PLUGIN_WORKSPACE"],
      stopping: false,
      stopped: false,
    };
    hosts.push(seen);
    const shutdown = host.shutdown.bind(host);
    host.shutdown = async (reason) => {
      seen.stopping = true;
      await hold?.(seen);
      const result = await shutdown(reason);
      seen.stopped = true;
      return result;
    };
    return host;
  });
  return hosts;
}

/** Every file under the folder with its contents, so any write there shows. */
function filesOf(directory: string, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(join(directory, prefix))) {
    const path = join(prefix, name);
    if (statSync(join(directory, path)).isDirectory())
      Object.assign(files, filesOf(directory, path));
    else files[path] = readFileSync(join(directory, path), "base64");
  }
  return files;
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("a run from another folder uses a host started there, which stops when its window closes, leaving the launch folder alone", async () => {
  const hosts = watchHosts();
  const f = await fixture();
  try {
    const launch = realpathSync(f.workspaceDirectory);
    const outside = join(launch, "..", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "note.txt"), "outside note");
    const folder = realpathSync(outside);
    const launchFiles = filesOf(launch);
    const launchHosts = hosts.filter((host) => host.workspace === launch);
    await expect(f.runIn(outside, "List child roles")).resolves.toMatchObject({
      status: "completed",
    });
    expect(f.toolResults.join("")).toContain("roles:review");
    expect(hosts.filter((host) => host.workspace === folder)).toHaveLength(1);
    // Its window closed and nothing else works there: the folder's host goes.
    await eventually(() =>
      expect(hosts.filter((host) => host.workspace === folder && host.stopped)).toHaveLength(1),
    );
    expect(launchHosts).not.toEqual([]);
    expect(hosts.filter((host) => host.workspace === launch)).toEqual(launchHosts);
    expect(launchHosts.filter((host) => host.stopping)).toEqual([]);
    expect(filesOf(launch)).toEqual(launchFiles);
  } finally {
    await f.close();
  }
}, 60_000);

it("a chat channel package keeps its one launch-folder host while another folder's windows open and close", async () => {
  const hosts = watchHosts();
  const f = await fixture({ channel: true });
  try {
    const launch = realpathSync(f.workspaceDirectory);
    const outside = join(launch, "..", "outside");
    mkdirSync(outside);
    const launchHosts = hosts.filter((host) => host.workspace === launch);
    expect(launchHosts).toHaveLength(1);
    // Calls count a start as it begins; `hosts` only gains it once the process is up.
    const start = vi.spyOn(ProcessPluginHost, "start");
    const before = start.mock.calls.length;
    // The second window opens after the first one's close released the folder.
    for (const id of ["first", "second"]) {
      const window = await f.connect();
      await window.sendFrame(encodeRpcRequest("client.runtime.open", id, { workspace: outside }));
      await window.close();
    }
    // No host started for the other folder, and the launch-folder host never stopped.
    expect(start).toHaveBeenCalledTimes(before);
    expect(launchHosts.filter((host) => host.stopping)).toEqual([]);
  } finally {
    await f.close();
  }
}, 60_000);

it("a window opening a folder while its host stops gets a new host there", async () => {
  const stopping = gate<void>();
  const proceed = gate<void>();
  let folder = "";
  const hosts = watchHosts((host) => {
    if (host.workspace !== folder) return undefined;
    stopping.resolve();
    return proceed.promise;
  });
  const f = await fixture();
  const held = await f.connect();
  try {
    const outside = join(f.workspaceDirectory, "..", "outside");
    mkdirSync(outside);
    folder = realpathSync(outside);
    await f.runIn(outside, "List child roles");
    await stopping.promise;
    // The window opens while the folder's last host is still stopping.
    await held.sendFrame(encodeRpcRequest("client.runtime.open", "held", { workspace: outside }));
    proceed.resolve();
    await eventually(() =>
      expect(hosts.filter((host) => host.workspace === folder)).toHaveLength(2),
    );
    const [first, second] = hosts.filter((host) => host.workspace === folder);
    await eventually(() => expect(first?.stopped).toBe(true));
    expect(second?.stopping).toBe(false);
  } finally {
    await held.close();
    await f.close();
  }
}, 60_000);
