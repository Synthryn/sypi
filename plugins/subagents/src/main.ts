import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  type PluginHostInstance,
  type PluginHostEffectSpec,
  type PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDescriptor, ContributionMode } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { delegate, parseTasks, settleWorktree, type DelegateHost } from "./delegate.ts";

const commandHandler = { id: "delegate", inputContract: "json-v1", outputContract: "json-v1" };
const tools = manifest.tools as ContributionDescriptor[];
const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "delegate",
    name: "delegate",
    description: manifest.commands[0]?.description ?? "Delegate to a pre-approved role",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "subagents-status",
    viewId: "subagents",
    actionHandler: null,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["text"],
    fallback: {
      kind: "text",
      text: "Child status is also available in the host queue. No automatic resume.",
    },
    root: {
      kind: "text",
      nodeId: "status",
      text: "Use /delegate <role> <task>. Pre-approved roles only; one level; parent joins; Stop cascades; no automatic resume. Default provider/active/queued/total limits: 2/2/8/16; host configuration may narrow or raise them.",
    },
  },
  ...tools,
];
const cancelledInvocations = new Set<string>();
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
let instance: PluginHostInstance;
let mode: ContributionMode | undefined;
let view: { registrationId: string; revision: string };
const presentationRevisions = new Map<string, string>();
const send = hostSender((line) => process.stdout.write(line));
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  const id = `p:subagents-${++serial}`;
  const { promise, resolve, reject } = Promise.withResolvers<PluginHostMethodMap[M]["result"]>();
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`${method}: deadline`));
  }, 120000);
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
  return promise;
}
async function effect(occurrenceId: string, spec: PluginHostEffectSpec) {
  const admitted = await request("host.effect.admit", {
    instanceId: instance.instanceId,
    occurrenceId,
    remainingMs: 115000,
    effect: spec,
  });
  const result = await request("host.effect.execute", {
    instanceId: instance.instanceId,
    occurrenceId,
    actionId: admitted.actionId,
    actionRevision: admitted.actionRevision,
    remainingMs: admitted.remainingMs,
  });
  if (result.status !== "completed")
    throw new Error(`${spec.kind}: ${result.status} (${result.reason ?? "unknown"})`);
  return result.value;
}
async function publish(occurrenceId: string, scope: PluginHostScope, text: string) {
  const published = (await effect(occurrenceId, {
    kind: "presentation.publish",
    registrationId: view.registrationId,
    expectedRevision: presentationRevisions.get(occurrenceId) ?? view.revision,
    delivery: {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: instance.package.id,
          pluginGeneration: instance.generation,
          viewId: "subagents",
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["text"],
        fallback: { kind: "text", text: text.slice(0, 12000) },
        root: { kind: "text", nodeId: "status", text: text.slice(0, 12000) },
      },
    },
  })) as { revision: string };
  presentationRevisions.set(occurrenceId, published.revision);
}
const host: DelegateHost = { effect, publish };
async function invoke(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  await initialized;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    let text: string;
    if (p.handler.id === "delegate") {
      const input = p.input as { arguments?: { text?: unknown } };
      const match =
        typeof input?.arguments?.text === "string" &&
        /^\s*(\S+)\s+([\s\S]+?)\s*$/.exec(input.arguments.text);
      if (!match || !match[1] || !match[2])
        throw new Error(
          "Use /delegate <role> <task>. Pre-approved roles only; one level; parent joins; Stop cascades; no automatic resume. Defaults provider/active/queued/total: 2/2/8/16, configurable by the user in hostChildWork.",
        );
      await publish(
        p.occurrenceId,
        p.scope,
        `Delegating to ${match[1]}; host queue owns live status and Stop. No automatic resume.`,
      );
      const result = (await effect(p.occurrenceId, {
        kind: "child.delegate",
        parentRunId: p.scope.runId,
        roleId: match[1],
        task: match[2],
      })) as { text: string };
      text = result.text;
    } else if (p.handler.id === "delegate-tool") {
      text = await delegate(
        host,
        p.occurrenceId,
        p.scope,
        p.invocationId,
        parseTasks(p.input as Record<string, unknown>),
        () => cancelledInvocations.has(p.invocationId),
      );
    } else if (p.handler.id === "delegate-apply") {
      const input = p.input as { child: string; action: "apply" | "discard" };
      text = await settleWorktree(host, p.occurrenceId, p.scope, input.child, input.action);
    } else throw new Error("Unknown handler");
    text = text.slice(0, 24000);
    await publish(p.occurrenceId, p.scope, text);
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output: { text },
      },
    });
  } catch (error) {
    const reason = String(error).slice(0, 1024);
    if (p.occurrenceId) await publish(p.occurrenceId, p.scope, reason).catch(() => {});
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "failed",
        effects: "unknown",
        reason,
      },
    });
  } finally {
    cancelledInvocations.delete(p.invocationId);
    if (p.occurrenceId) presentationRevisions.delete(p.occurrenceId);
  }
}
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  try {
    if (Buffer.byteLength(line) > 65536) throw new Error("Host frame overflow");
    const probe = JSON.parse(line) as { id?: string };
    const waiter = probe.id ? pending.get(probe.id) : undefined;
    const frame = decodePluginHostFrame(Buffer.from(`${line}\n`), {
      direction: "host-to-plugin",
      responseMethod: waiter?.method,
      protocol: { major: 1, minor: 1 },
      features: [
        "host.supervision.v1",
        "host.effects.v1",
        "host.contributions.v1",
        "host.child-work.v1",
      ],
      contributionMode: mode,
    });
    if (!("method" in frame)) {
      if (!waiter || !probe.id) throw new Error("Unsolicited response");
      clearTimeout(waiter.timer);
      pending.delete(probe.id);
      if ("error" in frame) waiter.reject(new Error(frame.error.message));
      else waiter.resolve(frame.result);
    } else if (frame.method === "plugin.invoke") void invoke(frame).catch(fatal);
    else if (frame.method === "plugin.ping")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, nonce: frame.params.nonce, status: "alive" },
      });
    else if (frame.method === "plugin.cancel") {
      cancelledInvocations.add(frame.params.invocationId);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          invocationId: frame.params.invocationId,
          status: "accepted",
        },
      });
    } else if (frame.method === "plugin.shutdown") {
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, status: "accepted" },
      });
      process.exit(0);
    }
  } catch (error) {
    fatal(error);
  }
});
lines.on("close", () => process.exit(0));
function fatal(error: unknown) {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  process.exit(2);
}
const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision) throw new Error("Missing trusted bootstrap identity");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [
      "host.supervision.v1",
      "host.effects.v1",
      "host.contributions.v1",
      "host.child-work.v1",
    ],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instance = handshake.instance;
  await request("host.ready", { instanceId: instance.instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId: instance.instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: ["contribution.registry.v1", "contribution.portable.v1"],
      optionalFeatures: [],
      requiredInteractions: ["text"],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  mode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId: instance.instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described" || !described.results[1])
    throw new Error("Contribution registration refused");
  view = described.results[1];
})();
void initialized.catch(fatal);
