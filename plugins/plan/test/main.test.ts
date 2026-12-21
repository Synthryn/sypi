import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  decodePluginHostFrame,
  negotiatePluginHost,
  type PluginHostInstance,
  type PluginHostRequest,
} from "@synthryn/sypi/sdk/host";

const main = join(resolve(import.meta.dirname, ".."), "dist/main.js");
const pkg = {
  origin: "local",
  id: "plan",
  version: { major: 0, minor: 1, patch: 0 },
  digest: "digest",
};
const instance: PluginHostInstance = {
  runtimeId: "runtime",
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
  stateNamespace: "plan",
  package: pkg,
};
const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  operationId: "operation",
  runId: "run",
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
};
const features = new Set([
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
]);
const mode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1", "contribution.hooks.v1"],
  interactions: ["text", "group", "input", "button"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};

/** Drives the real plan plugin process as the host: `execute` answers each effect execution. */
async function failedInvoke(execute: (effect: string) => Record<string, unknown>) {
  const child = spawn(process.execPath, [main], {
    env: {
      ...process.env,
      SYPI_PLUGIN_PACKAGE: JSON.stringify(pkg),
      SYPI_PLUGIN_REGISTRY_REVISION: "registry",
      SYPI_PLUGIN_WORKSPACE: "/workspace",
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const send = (frame: unknown) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const effects = new Map<string, string>();
  let buffered = "";
  const reply = new Promise<Record<string, unknown>>((done, fail) => {
    child.once("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
        const line = buffered.slice(0, end + 1);
        buffered = buffered.slice(end + 1);
        const raw = JSON.parse(line) as {
          id?: string;
          method?: string;
          result?: Record<string, unknown>;
        };
        if (raw.method === undefined && raw.id === "h:invoke") return done(raw.result ?? {});
        if (raw.method === undefined) continue;
        const frame = decodePluginHostFrame(new TextEncoder().encode(line), {
          direction: "plugin-to-host",
          protocol: { major: 1, minor: 1 },
          features: [...features] as never,
          contributionMode: mode as never,
        }) as PluginHostRequest;
        if (!("id" in frame)) continue;
        const { id, params } = frame as {
          id: string;
          params: { occurrenceId: string; effect?: { kind: string } };
        };
        const action = { instanceId: "instance", occurrenceId: params.occurrenceId };
        const results: Record<string, unknown> = {
          "host.handshake": null,
          "host.ready": { instanceId: "instance", status: "validated" },
          "host.contributions.negotiate": {
            instanceId: "instance",
            negotiation: { status: "selected", mode },
          },
          "host.contributions.describe": {
            status: "described",
            registryRevision: "next",
            results: [0, 1, 2, 3, 4, 5, 6].map((n) => ({
              kind: "added",
              registrationId: `registration-${n}`,
              revision: "revision",
              state: "described",
            })),
          },
          "host.configuration.read": { ...action, configRevision: "config", configuration: {} },
          "host.effect.admit": {
            ...action,
            actionId: "action",
            actionRevision: "revision",
            remainingMs: 1000,
          },
        };
        if (frame.method === "host.handshake")
          send(
            negotiatePluginHost(
              frame,
              instance,
              { major: 0, minor: 1, patch: 0 },
              {
                revision: "grants",
                actions: [],
              },
              features,
            ),
          );
        else if (frame.method === "host.effect.execute") {
          const kind = effects.get(params.occurrenceId) ?? "";
          send({
            jsonrpc: "2.0",
            id,
            result: { ...action, actionId: "action", ...execute(kind), reason: null },
          });
        } else send({ jsonrpc: "2.0", id, result: results[frame.method] });
        if (frame.method === "host.effect.admit")
          effects.set(params.occurrenceId, params.effect?.kind ?? "");
        if (frame.method === "host.contributions.describe")
          send({
            jsonrpc: "2.0",
            id: "h:invoke",
            method: "plugin.invoke",
            params: {
              instanceId: "instance",
              invocationId: "invocation",
              occurrenceId: "occurrence",
              scope,
              handler: { id: "plan", inputContract: "json-v1", outputContract: "json-v1" },
              remainingMs: 5000,
              input: null,
            },
          });
      }
    });
  });
  try {
    return await reply;
  } finally {
    child.kill();
  }
}
const done = { status: "completed", effects: "known", value: { revision: null, value: null } };

it("a failure before any effect reports effects none through the real plugin", async () => {
  const result = await failedInvoke(() => ({ status: "refused", effects: "none", value: null }));
  expect(result).toMatchObject({ status: "failed", effects: "none" });
});

it("a failure after an effect ran reports effects unknown through the real plugin", async () => {
  const result = await failedInvoke((kind) =>
    kind === "state.read" ? done : { status: "failed", effects: "unknown", value: null },
  );
  expect(result).toMatchObject({ status: "failed", effects: "unknown" });
});
