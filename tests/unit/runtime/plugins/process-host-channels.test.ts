import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { PluginHostScope } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import type { ChannelFrame } from "../../../../packages/runtime/src/plugins/channels.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { eventually } from "../../../helpers/eventually.ts";

const fixture = fileURLToPath(
  new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
);
const pkg = {
  origin: "fixture",
  id: "echo",
  version: { major: 0, minor: 1, patch: 0 },
  digest: "fixture-digest",
};
const handler = { id: "echo", inputContract: "json-v1", outputContract: "json-v1" };
const scope: PluginHostScope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};

async function start(root: string, channels: (frame: ChannelFrame) => void) {
  return ProcessPluginHost.start({
    executable: realpathSync(process.execPath),
    argv: [fixture, "echo", JSON.stringify(pkg)],
    cwd: realpathSync(root),
    env: {},
    stateRoot: root,
    instance: {
      runtimeId: "runtime",
      instanceId: "instance-0",
      profileId: "profile",
      generation: "generation",
      configRevision: "config",
      stateNamespace: "state",
      package: pkg,
    },
    grants: { revision: "grants", actions: ["handler.invoke", "operation.cancel-own"] },
    readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
    handlers: [{ handler, validators: { input: () => true, output: () => true } }],
    ledger: new PluginHostReservationModel(),
    channels,
  });
}

it("a package's channel frames reach the host and the host's replies reach the package", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-channel-frames-"));
  const frames: ChannelFrame[] = [];
  const host = await start(root, (frame) => void frames.push(frame));
  try {
    await host.ready;
    await host.invoke("call", scope, handler, "channel");
    await eventually(() => expect(frames.length).toBe(1));
    expect(frames[0]).toEqual({
      jsonrpc: "2.0",
      method: "plugin.channel.inbound",
      params: {
        instanceId: "instance-0",
        channelId: "chat",
        sender: "U1",
        conversation: "D1",
        text: "hello",
      },
    });
    host.notifyChannel({
      method: "plugin.channel.reply",
      params: {
        channelId: "chat",
        conversation: "D1",
        text: "done",
        occurrenceId: "o1",
        remainingMs: 1000,
      },
    });
    await eventually(() => expect(frames.length).toBe(2));
    expect(frames[1]).toMatchObject({
      method: "plugin.channel.send",
      params: { channelId: "chat", data: "done" },
    });
  } finally {
    await host.shutdown("failed");
    await host.completed;
    await rm(root, { recursive: true, force: true });
  }
}, 8000);

it("a channel frame naming another instance ends the package and is never routed", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-channel-spoof-"));
  const frames: ChannelFrame[] = [];
  const host = await start(root, (frame) => void frames.push(frame));
  try {
    await host.ready;
    await host.invoke("call", scope, handler, "channel-spoof").catch(() => undefined);
    await host.completed;
    expect(frames).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 8000);
