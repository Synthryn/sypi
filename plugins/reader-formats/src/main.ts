import { fileURLToPath } from "node:url";
import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  isPluginHostPackage,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import { ADDRESS_CONTRIBUTION_ID, addressRequest } from "@synthryn/sypi/sdk/addresses";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { readAddress } from "./address.ts";
import { declarations } from "./declarations.ts";
import { serveQuery } from "./sqlite.ts";
import { maxPagesOf } from "./settings.ts";
import { runTool, type Context } from "./tools.ts";

const send = hostSender((line) => process.stdout.write(line));
const fail = (error: unknown) => {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  process.exit(2);
};

// A SQLite query child re-enters this bundle; it must not speak the host protocol.
if (!serveQuery()) start();

function start(): void {
  let serial = 0;
  let mode: ContributionMode | undefined;
  const pending = new Map<
    string,
    {
      method: PluginHostMethod;
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  const cancelled = new Set<string>();
  const running = new Map<string, AbortController>();
  let work = Promise.resolve();
  const request = <M extends PluginHostMethod>(
    method: M,
    params: PluginHostMethodMap[M]["params"],
  ): Promise<PluginHostMethodMap[M]["result"]> =>
    new Promise((resolve, reject) => {
      const id = `p:reader-${++serial}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Host deadline"));
      }, 15000);
      pending.set(id, {
        method,
        resolve: (value) => resolve(value as PluginHostMethodMap[M]["result"]),
        reject,
        timer,
      });
      try {
        send({ jsonrpc: "2.0", id, method, params } as PluginHostRequest);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  const context: Context = {
    workspace: workspace ?? "",
    queryEntry: fileURLToPath(import.meta.url),
    maxPages: maxPagesOf(process.env["SYPI_PLUGIN_SETTINGS"]),
  };

  async function invoke(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
    const p = frame.params;
    try {
      await initialized;
      if (!workspace) throw new Error("Missing workspace location");
      if (!p.occurrenceId || cancelled.delete(p.invocationId))
        throw new Error("Cancelled or missing occurrence");
      const abort = new AbortController();
      running.set(p.invocationId, abort);
      const call = { ...context, signal: abort.signal };
      const output = await (
        p.handler.id === ADDRESS_CONTRIBUTION_ID
          ? readAddress(call, addressRequest(p.input))
          : runTool(call, p.handler.id, p.input)
      ).finally(() => running.delete(p.invocationId));
      if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: p.instanceId,
          invocationId: p.invocationId,
          status: "completed",
          output: { ...output },
        },
      });
    } catch (error) {
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: p.instanceId,
          invocationId: p.invocationId,
          status: "failed",
          effects: "none",
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 1024),
        },
      });
    }
  }

  let buffer = Buffer.alloc(0);
  process.stdin.on("data", (bytes: Buffer) => {
    try {
      buffer = Buffer.concat([buffer, bytes]);
      while (buffer.includes(10)) {
        const end = buffer.indexOf(10) + 1;
        if (end > 65536) throw new Error("Host frame overflow");
        const encoded = buffer.subarray(0, end);
        buffer = buffer.subarray(end);
        const probeId = hostFrameId(encoded);
        const waiter = probeId ? pending.get(probeId) : undefined;
        const frame = decodePluginHostFrame(encoded, {
          direction: "host-to-plugin",
          ...(waiter ? { responseMethod: waiter.method } : {}),
          protocol: { major: 1, minor: 1 },
          features: ["host.supervision.v1", "host.effects.v1", "host.contributions.v1"],
          ...(mode ? { contributionMode: mode } : {}),
        });
        if (!("method" in frame)) {
          if (!waiter || !probeId) throw new Error("Unsolicited response");
          clearTimeout(waiter.timer);
          pending.delete(probeId);
          if ("error" in frame) waiter.reject(new Error(frame.error.message));
          else waiter.resolve(frame.result);
        } else if (frame.method === "plugin.ping")
          send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "alive" } });
        else if (frame.method === "plugin.cancel") {
          cancelled.add(frame.params.invocationId);
          running.get(frame.params.invocationId)?.abort();
          send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "accepted" } });
        } else if (frame.method === "plugin.shutdown") {
          send({
            jsonrpc: "2.0",
            id: frame.id,
            result: { instanceId: frame.params.instanceId, status: "accepted" },
          });
          process.exit(0);
        } else if (frame.method === "plugin.invoke")
          work = work.then(() => invoke(frame)).catch(fail);
      }
      if (buffer.length > 65536) throw new Error("Host frame overflow");
    } catch (error) {
      fail(error);
    }
  });
  process.stdin.on("end", () => process.exit(0));
  const initialized = (async () => {
    const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
    const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
    if (!isPluginHostPackage(pkg) || !revision)
      throw new Error("Missing trusted bootstrap identity");
    const handshake = await request("host.handshake", {
      protocols: [{ major: 1, minor: 1 }],
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      package: pkg,
      requiredFeatures: ["host.supervision.v1", "host.effects.v1", "host.contributions.v1"],
      optionalFeatures: [],
      limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
    });
    const instanceId = handshake.instance.instanceId;
    await request("host.ready", { instanceId, status: "ready" });
    const negotiated = await request("host.contributions.negotiate", {
      instanceId,
      handshake: {
        protocols: [{ major: 1, minor: 1 }],
        requiredFeatures: ["contribution.registry.v1", "contribution.portable.v1"],
        optionalFeatures: [],
        requiredInteractions: ["text"],
        optionalInteractions: [],
        limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
      },
    });
    if (negotiated.negotiation.status !== "selected")
      throw new Error(negotiated.negotiation.reason);
    mode = negotiated.negotiation.mode;
    const described = await request("host.contributions.describe", {
      instanceId,
      expectedRegistryRevision: revision,
      mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
    });
    if (described.status !== "described") throw new Error(described.reason);
  })();
  void initialized.catch(fail);
}
