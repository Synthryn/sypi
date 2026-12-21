import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  type PluginHostJson,
  toHostJson,
  hostFrameId,
  isRecord,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { isResultProjectionInput } from "@synthryn/sypi/sdk/hooks";
import { declarations } from "./declarations.ts";
import { reduce } from "./reduce.ts";
import type { OutlineLevel } from "./outline.ts";

const names = (value: unknown) =>
  typeof value === "string"
    ? value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    : [];
/** Package settings: `shapes` (on unless false), `sourceOutlineLevel` and the `except`/`only` program lists. */
const options = (() => {
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(process.env["SYPI_PLUGIN_SETTINGS"] ?? "{}");
    if (isRecord(parsed)) settings = parsed;
  } catch {
    // Unreadable settings keep the defaults.
  }
  const sourceOutlineLevel: OutlineLevel =
    settings["sourceOutlineLevel"] === "aggressive" ? "aggressive" : "default";
  return {
    shapes: settings["shapes"] !== false,
    except: names(settings["except"]),
    only: names(settings["only"]),
    sourceOutlineLevel,
  };
})();
let serial = 0;
let instanceId = "";
let contributionMode: ContributionMode | undefined;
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
const send = hostSender((line) => process.stdout.write(line));
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  // ES2022 lacks Promise.withResolvers, matching the other process packages.
  return new Promise((resolve, reject) => {
    const id = `p:reducer-${++serial}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("host deadline; not retried"));
    }, 10000);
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
}
async function invoke(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  const p = frame.params;
  try {
    await initialized;
    if (!p.occurrenceId || cancelled.delete(p.invocationId))
      throw new Error("cancelled invocation");
    let output: PluginHostJson;
    if (p.handler.id === "reduce") {
      if (!isResultProjectionInput(p.input)) throw new TypeError("invalid projection input");
      output = toHostJson(reduce(p.input, options));
    } else if (p.handler.id === "original-read") {
      const args = p.input as {
        submissionId: string;
        effectId: string;
        offset: number;
        length: number;
      };
      const admitted = await request("host.effect.admit", {
        instanceId,
        occurrenceId: p.occurrenceId,
        remainingMs: 10000,
        effect: { kind: "original.read", ...args },
      });
      const executed = await request("host.effect.execute", {
        instanceId,
        occurrenceId: p.occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: 10000,
      });
      if (executed.status !== "completed") throw new Error("original read refused or interrupted");
      const status = isRecord(executed.value) ? executed.value["status"] : undefined;
      if (typeof status !== "string") throw new Error("original read returned no status");
      output = {
        status,
        storedJsonRangeChunks: JSON.stringify(executed.value).match(/[\s\S]{1,2048}/gu) ?? [],
      };
    } else throw new Error("unknown reducer handler");
    if (cancelled.delete(p.invocationId)) throw new Error("cancelled invocation");
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output,
      },
    });
  } catch (error) {
    process.stderr.write(`${String(error).slice(0, 1024)}\n`);
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "failed",
        effects: "none",
        reason: "reducer failed; no retry",
      },
    });
  }
}
let buffered: number[] = [];
process.stdin.on("data", (bytes: Buffer) => {
  try {
    for (const byte of bytes) {
      buffered.push(byte);
      if (buffered.length > 65536) throw new Error("host frame overflow");
      if (byte !== 10) continue;
      const encoded = Uint8Array.from(buffered);
      buffered = [];
      const probeId = hostFrameId(encoded);
      const waiter = probeId ? pending.get(probeId) : undefined;
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        ...(waiter ? { responseMethod: waiter.method } : {}),
        protocol: { major: 1, minor: 1 },
        features: ["host.supervision.v1", "host.effects.v1", "host.contributions.v1"],
        ...(contributionMode ? { contributionMode } : {}),
      });
      if (!("method" in frame)) {
        if (!waiter || !probeId) throw new Error("unsolicited response");
        clearTimeout(waiter.timer);
        pending.delete(probeId);
        if ("error" in frame) waiter.reject(new Error(frame.error.message));
        else waiter.resolve(frame.result);
      } else if (frame.method === "plugin.ping")
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            nonce: frame.params.nonce,
            status: "alive",
          },
        });
      else if (frame.method === "plugin.shutdown") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        process.exit(0);
      } else if (frame.method === "plugin.cancel") {
        cancelled.add(frame.params.invocationId);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            invocationId: frame.params.invocationId,
            status: "accepted",
          },
        });
      } else if (frame.method === "plugin.invoke") void invoke(frame);
    }
  } catch (error) {
    process.stderr.write(`${String(error).slice(0, 1024)}\n`);
    process.exit(2);
  }
});
process.stdin.on("end", () => process.exit(0));
const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision) throw new Error("missing trusted reducer bootstrap");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: ["host.supervision.v1", "host.effects.v1", "host.contributions.v1"],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instanceId = handshake.instance.instanceId;
  await request("host.ready", { instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: ["contribution.registry.v1", "contribution.hooks.v1"],
      optionalFeatures: [],
      requiredInteractions: [],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  contributionMode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error("reducer registration refused");
})().catch((error) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(2);
});
