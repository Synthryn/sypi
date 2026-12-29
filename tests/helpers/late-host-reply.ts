import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  negotiatePluginHost,
  type PluginHostFeature,
  type PluginHostRequest,
} from "../../packages/plugin-sdk/src/host.ts";

// A message on the IPC channel (Windows has no SIGUSR2) makes `ELAPSED_MS` pass at once: the host deadlines that short fire, so no test waits them out.
const ELAPSE = `const live = new Map(), set = setTimeout, clear = clearTimeout;
globalThis.setTimeout = (run, ms, ...args) => {
  const timer = set(() => (live.delete(timer), run(...args)), ms);
  if (ms >= 10000) live.set(timer, { ms, run: () => run(...args) });
  return timer;
};
globalThis.clearTimeout = (timer) => (live.delete(timer), clear(timer));
process.on("message", () => {
  for (const [timer, { ms, run }] of live)
    if (ms <= Number(process.env.ELAPSED_MS)) (clear(timer), live.delete(timer), run());
  process.stderr.write("elapsed\\n");
});
process.channel?.unref();`;

interface Frame {
  id?: string;
  method?: string;
  params?: {
    requiredFeatures?: PluginHostFeature[];
    handshake?: Record<string, unknown>;
    mutations?: unknown[];
  };
  result?: Record<string, unknown>;
}

/**
 * Drives a real plugin process as its host: one tool call whose `host.effect.execute` is answered
 * `afterMs` later, as when the user takes that long to approve; then a ping.
 */
export async function slowApproval(options: {
  main: string;
  pluginId: string;
  tool: string;
  input: unknown;
  configuration: unknown;
  env?: Record<string, string>;
  afterMs: number;
  value?: unknown;
}) {
  const pkg = {
    origin: "local" as const,
    id: options.pluginId,
    version: { major: 0, minor: 1, patch: 0 },
    digest: "digest",
  };
  const instance = {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "profile",
    generation: "generation",
    configRevision: "config",
    stateNamespace: options.pluginId,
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
  const child = spawn(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(ELAPSE)}`, options.main],
    {
      env: {
        ...process.env,
        SYPI_PLUGIN_PACKAGE: JSON.stringify(pkg),
        SYPI_PLUGIN_REGISTRY_REVISION: "registry",
        SYPI_PLUGIN_WORKSPACE: "/workspace",
        ELAPSED_MS: String(options.afterMs),
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    },
  ) as ChildProcessWithoutNullStreams;
  let stderr = "";
  const send = (frame: unknown) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const occurrence = { instanceId: "instance", occurrenceId: "occurrence" };
  const action = { ...occurrence, actionId: "action" };
  const cancels: unknown[] = [];
  let execute = "";
  let outcome: Record<string, unknown> | undefined;
  let buffered = "";
  let answered = false;
  // Only after both, so a reply that kills the plugin does so before it can answer the ping.
  const ping = () => {
    if (answered && outcome)
      send({
        jsonrpc: "2.0",
        id: "h:ping",
        method: "plugin.ping",
        params: { instanceId: "instance", nonce: "nonce" },
      });
  };
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    if (answered || !stderr.includes("elapsed\n")) return;
    send({
      jsonrpc: "2.0",
      id: execute,
      result: {
        ...action,
        status: "completed",
        effects: "known",
        value: options.value ?? null,
        reason: null,
      },
    });
    answered = true;
    ping();
  });
  const alive = new Promise<boolean>((done, fail) => {
    child.once("error", fail);
    child.once("close", () => done(false));
    child.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
        const frame = JSON.parse(buffered.slice(0, end)) as Frame;
        buffered = buffered.slice(end + 1);
        const { id, method, params = {} } = frame;
        const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
        if (method === undefined) {
          if (id === "h:ping") done(true);
          if (id !== "h:invoke") continue;
          outcome = frame.result;
          ping();
        } else if (method === "host.handshake") {
          // The plugin under test wrote it; negotiation validates it again.
          const handshake = frame as unknown as Extract<
            PluginHostRequest,
            { method: "host.handshake" }
          >;
          send(
            negotiatePluginHost(
              handshake,
              instance,
              { major: 0, minor: 1, patch: 0 },
              { revision: "grants", actions: [] },
              new Set(params.requiredFeatures),
            ),
          );
        } else if (method === "host.ready") reply({ instanceId: "instance", status: "validated" });
        else if (method === "host.contributions.negotiate") {
          const wanted = params.handshake ?? {};
          reply({
            instanceId: "instance",
            negotiation: {
              status: "selected",
              mode: {
                protocol: { major: 1, minor: 1 },
                features: wanted["requiredFeatures"],
                interactions: wanted["requiredInteractions"],
                limits: wanted["limits"],
              },
            },
          });
        } else if (method === "host.contributions.describe") {
          reply({
            status: "described",
            registryRevision: "next",
            results: (params.mutations ?? []).map((_, n) => ({
              kind: "added",
              registrationId: `registration-${n}`,
              revision: "revision",
              state: "described",
            })),
          });
          send({
            jsonrpc: "2.0",
            id: "h:invoke",
            method: "plugin.invoke",
            params: {
              instanceId: "instance",
              invocationId: "invocation",
              occurrenceId: "occurrence",
              scope,
              handler: { id: options.tool, inputContract: "json-v1", outputContract: "json-v1" },
              remainingMs: 60000,
              input: options.input,
            },
          });
        } else if (method === "host.configuration.read")
          reply({ ...occurrence, configRevision: "config", configuration: options.configuration });
        else if (method === "host.effect.admit")
          reply({ ...action, actionRevision: "revision", remainingMs: 30000 });
        else if (method === "host.effect.execute") {
          execute = id ?? "";
          child.send("elapse");
        } else if (method === "host.effect.cancel") {
          cancels.push(params);
          reply({ instanceId: "instance", actionId: "action", status: "accepted" });
        }
      }
    });
  });
  try {
    return { alive: await alive, outcome, cancels, stderr };
  } finally {
    child.kill();
  }
}
