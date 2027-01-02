import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import {
  negotiatePluginHost,
  type PluginHostFeature,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "../../packages/plugin-sdk/src/host.ts";
import type { ContributionDescriptor } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginObserverInput } from "../../packages/plugin-sdk/src/hooks.ts";
import type { ContributionRecord } from "../../packages/runtime/src/plugins/contribution-registry.ts";
import {
  PluginEventPublisher,
  type ObserverConnection,
} from "../../packages/runtime/src/plugins/hooks.ts";

const QUEUE_EVENTS = 32;
export const observedScope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  operationId: "operation",
  runId: "run",
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
};
interface Frame {
  id?: string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

/**
 * A real plugin process whose observers are fed by the runtime's own event publisher, so a report it
 * fails has the consequence it has in the runtime. `answer` gives the plugin's settings and effects
 * their result; what it throws is the host's refusal.
 */
export async function observedPlugin(options: {
  main: string;
  pluginId: string;
  env: Record<string, string>;
  answer: (request: "settings" | "effect") => unknown;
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
  const child = spawn(process.execPath, [options.main], {
    env: {
      ...process.env,
      SYPI_PLUGIN_PACKAGE: JSON.stringify(pkg),
      SYPI_PLUGIN_REGISTRY_REVISION: "registry",
      ...options.env,
    },
    stdio: ["pipe", "pipe", "ignore"],
  }) as unknown as ChildProcessWithoutNullStreams;
  const exited = once(child, "exit");
  const events = new PluginEventPublisher();
  const closed: string[] = [];
  const send = (frame: unknown) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  let serial = 0;
  const waiting = new Map<string, (result: Record<string, unknown>) => void>();
  const ask = (method: string, params: Record<string, unknown>) => {
    const id = `h:${++serial}`;
    const reply = new Promise<Record<string, unknown>>((resolve) => waiting.set(id, resolve));
    send({ jsonrpc: "2.0", id, method, params });
    return reply;
  };
  const connection = {
    instance,
    queueEvents: QUEUE_EVENTS,
    eligible: () => true,
    belongsTo: () => true,
    associated: () => true,
    observe: (params: Record<string, unknown>) =>
      ask("plugin.observe", { ...params, occurrenceId: `occurrence-${++serial}` }),
    cancel: () => {},
    fence: () => {},
    closed: (params: { reason: string }) => {
      closed.push(params.reason);
      send({ jsonrpc: "2.0", method: "host.events.closed", params });
    },
    reserve: () => {},
    release: () => {},
  } as unknown as ObserverConnection;

  let descriptors: readonly ContributionDescriptor[] = [];
  let subscribed = 0;
  let ready!: () => void;
  const started = new Promise<void>((resolve) => (ready = resolve));
  const results = ({ id = "", method, params = {} }: Frame): unknown => {
    const action = {
      instanceId: "instance",
      occurrenceId: params["occurrenceId"],
      actionId: "action",
    };
    switch (method) {
      case "host.ready":
        return { instanceId: "instance", status: "validated" };
      case "host.contributions.negotiate": {
        const wanted = params["handshake"] as Record<string, unknown>;
        return {
          instanceId: "instance",
          negotiation: {
            status: "selected",
            mode: {
              protocol: { major: 1, minor: 1 },
              features: wanted["requiredFeatures"],
              interactions: [
                ...(wanted["requiredInteractions"] as string[]),
                ...(wanted["optionalInteractions"] as string[]),
              ],
              limits: wanted["limits"],
            },
          },
        };
      }
      case "host.contributions.describe":
        descriptors = (
          params as unknown as PluginHostMethodMap["host.contributions.describe"]["params"]
        ).mutations.flatMap((mutation) => (mutation.kind === "add" ? [mutation.descriptor] : []));
        return {
          status: "described",
          registryRevision: "next",
          results: descriptors.map((_, n) => ({
            kind: "added",
            registrationId: `registration-${n}`,
            revision: "revision",
            state: "described",
          })),
        };
      case "host.events.subscribe": {
        const descriptor =
          descriptors[Number(String(params["registrationId"]).slice("registration-".length))];
        return events.subscribe(connection, {
          key: {
            origin: pkg.origin,
            packageId: pkg.id,
            contributionId: descriptor?.contributionId,
            generation: "generation",
          },
          descriptor,
        } as unknown as ContributionRecord);
      }
      case "host.configuration.read":
        return {
          instanceId: "instance",
          occurrenceId: params["occurrenceId"],
          configRevision: "config",
          configuration: options.answer("settings"),
        };
      case "host.effect.admit":
        options.answer("effect");
        return { ...action, actionRevision: "revision", remainingMs: 5000 };
      case "host.effect.execute":
        return {
          ...action,
          status: "completed",
          effects: "known",
          value: { revision: `shown-${id}` },
          reason: null,
        };
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  const take = (frame: Frame) => {
    const { id = "", method } = frame;
    if (method === undefined) {
      waiting.get(id)?.(frame.result ?? {});
      waiting.delete(id);
    } else if (method === "host.handshake")
      send(
        negotiatePluginHost(
          frame as unknown as Extract<PluginHostRequest, { method: "host.handshake" }>,
          instance,
          { major: 0, minor: 1, patch: 0 },
          { revision: "grants", actions: [] },
          new Set(frame.params?.["requiredFeatures"] as PluginHostFeature[]),
        ),
      );
    else if (frame.id !== undefined) {
      let result: unknown;
      try {
        result = results(frame);
      } catch (error) {
        send({ jsonrpc: "2.0", id, error: { code: -32000, message: String(error) } });
        return;
      }
      send({ jsonrpc: "2.0", id, result });
      if (
        method === "host.events.subscribe" &&
        ++subscribed === descriptors.filter(({ kind }) => kind === "observer").length
      )
        ready();
    }
  };
  let buffered = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      take(JSON.parse(line) as Frame);
    }
  });
  await Promise.race([
    started,
    exited.then(([code]) => {
      throw new Error(`the plugin ended with ${String(code)}`);
    }),
  ]);

  let published = 0;
  return {
    /** Why the publisher ended the plugin's subscriptions, in order. */
    closed,
    publish: (event: Pick<PluginObserverInput, "phase"> & Partial<PluginObserverInput>) =>
      events.publish({
        origin: { profileId: "profile", configRevision: "config", submissionId: "turn" },
        event: {
          context: { kind: "operation", scope: observedScope },
          eventId: `event-${++published}`,
          revision: "1",
          outcome: "completed",
          relatedId: `related-${published}`,
          subject: { kind: "none" },
          ...event,
        },
      }),
    /** Resolves when the plugin has answered for everything that was published. */
    settled: () => events.settleConnection("instance"),
    /** Calls one of the plugin's handlers and gives its output. */
    invoke: async (handler: Record<string, string>, input: unknown) => {
      const result = await ask("plugin.invoke", {
        instanceId: "instance",
        invocationId: `invocation-${++serial}`,
        occurrenceId: `occurrence-${serial}`,
        scope: observedScope,
        handler,
        remainingMs: 30_000,
        input,
      });
      if (result["status"] !== "completed") throw new Error(String(result["reason"]));
      return result["output"];
    },
    /** Ends the plugin as the runtime does. */
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      void ask("plugin.shutdown", { instanceId: "instance", reason: "drained" });
      await exited;
    },
  };
}
