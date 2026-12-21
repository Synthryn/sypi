import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { CommitConsumer, type Request } from "./commit.ts";
import { configure } from "./config.ts";
import { declarations } from "./declarations.ts";
import { GitError, runTool } from "./git.ts";
import { repoFor } from "./worktree.ts";

const pending = new Map<
  string,
  {
    method: PluginHostMethod;
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
  }
>();
let serial = 0;
let instanceId: string | undefined;
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:git-${++serial}`;
    const timer = setTimeout(
      () => {
        pending.delete(id);
        reject(new Error(`${method}: deadline`));
      },
      method === "host.effect.execute" ? 120000 : 10000,
    );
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
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: { instanceId, severity: "error", code: "git-failed", message },
    });
};
let consumer: CommitConsumer;
let workspace = "";
let initialized: Promise<void>;
let work = Promise.resolve();
const cancelled = new Set<string>();
async function tool(id: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new GitError("Invalid input");
  return runTool(await repoFor(workspace), id, input as Record<string, unknown>);
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action") {
    const p = frame.params;
    try {
      if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
      if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
      const captured = await request("host.configuration.read", {
        instanceId: p.instanceId,
        occurrenceId: p.occurrenceId,
      });
      if (captured.configRevision !== p.scope.configRevision)
        throw new Error("Admitted configuration revision mismatch");
      configure(captured.configuration);
      const output =
        frame.method === "plugin.view.action"
          ? await consumer.action(frame.params)
          : frame.params.handler.id === "wt"
            ? await consumer.worktree(p.occurrenceId, p.scope, frame.params.input)
            : frame.params.handler.id === "commit" || frame.params.handler.id === "commit-split"
              ? await consumer.command(
                  p.occurrenceId,
                  p.scope,
                  frame.params.handler.id === "commit-split",
                )
              : await tool(frame.params.handler.id, frame.params.input);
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
      if (!(error instanceof GitError)) diagnostic(error);
      if (frame.method === "plugin.invoke")
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: p.instanceId,
            invocationId: p.invocationId,
            status: "failed",
            effects: error instanceof GitError ? error.effects : "unknown",
            reason: String(error).slice(0, 1024),
          },
        });
      else
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: p.instanceId,
            invocationId: p.invocationId,
            status: "failed",
            output: null,
          },
        });
    }
  }
}
let buffered: number[] = [];
let contributionMode: ContributionMode | undefined;
process.stdin.on("data", (bytes: Buffer) => {
  try {
    for (const byte of bytes) {
      buffered.push(byte);
      if (buffered.length > 65536) throw new Error("Host frame overflow");
      if (byte !== 10) continue;
      const encoded = Uint8Array.from(buffered);
      buffered = [];
      const probeId = hostFrameId(encoded);
      const waiter = probeId ? pending.get(probeId) : undefined;
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        responseMethod: waiter?.method,
        protocol: { major: 1, minor: 1 },
        features: [
          "host.supervision.v1",
          "host.effects.v1",
          "host.contributions.v1",
          "host.configuration.v1",
        ],
        contributionMode,
      });
      if (!("method" in frame)) {
        if (!waiter || !probeId) throw new Error("Unsolicited host response");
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
        const id = frame.params.invocationId;
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if ("id" in frame) work = work.then(() => handle(frame)).catch(diagnostic);
    }
  } catch (error) {
    diagnostic(error);
    process.exit(2);
  }
});
process.stdin.on("end", () => process.exit(0));
initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision)
    throw new Error("Missing trusted git bootstrap identity/registry revision");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [
      "host.supervision.v1",
      "host.effects.v1",
      "host.contributions.v1",
      "host.configuration.v1",
    ],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instanceId = handshake.instance.instanceId;
  await request("host.ready", { instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: ["contribution.registry.v1", "contribution.portable.v1"],
      optionalFeatures: [],
      requiredInteractions: ["text", "group", "choice", "input", "button"],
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
  if (described.status !== "described") throw new Error(described.reason);
  const view =
    described.results[declarations.findIndex((item) => item.contributionId === "commit-view")];
  if (!view) throw new Error("Missing commit view registration");
  const root = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!root) throw new Error("Missing plugin workspace location");
  workspace = root;
  consumer = new CommitConsumer(handshake.instance, request, view, workspace);
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
