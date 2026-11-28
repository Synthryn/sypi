import { createInterface } from "node:readline";
import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostEnvelope,
  type PluginHostInstance,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { ContributionDescriptor, ContributionMode } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { Host } from "./host.ts";
import { Panel, viewDeclaration } from "./panel.ts";
import { Refusal, TestRunner } from "./service.ts";
import { Store } from "./state.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
] as const;
const json = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
const HOOK = "tests-model";
const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "tests",
    name: "tests",
    description: manifest.commands[0]?.description ?? "Run the project's tests",
    handler: json("tests"),
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  manifest.tools[0] as ContributionDescriptor,
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: "model.before_request",
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
];

const pending = new Map<
  string,
  {
    method: PluginHostMethod;
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
  }
>();
// Running calls by invocation id, so plugin.cancel can stop their test runs.
const running = new Map<string, AbortController>();
let serial = 0;
let instance: PluginHostInstance;
let mode: ContributionMode | undefined;
let app: TestRunner;
const send = hostSender((line) => process.stdout.write(line));
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  const id = `p:tests-${++serial}`;
  const { promise, resolve, reject } = Promise.withResolvers<PluginHostMethodMap[M]["result"]>();
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`${method}: deadline`));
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
  return promise;
}
const tracker = trackEffects(request);

type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

async function handle(frame: Invocation) {
  await initialized;
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  try {
    if (!p.occurrenceId) throw new Refusal("Missing admitted occurrence");
    if (p.scope.profileId !== instance.profileId) throw new Error("Profile mismatch");
    let output: unknown;
    if (frame.method === "plugin.view.action") output = await app.action(frame.params);
    else {
      const id = frame.params.handler.id;
      const said = (frame.params.input as { arguments?: { text?: unknown } } | null)?.arguments
        ?.text;
      output =
        id === HOOK
          ? await app.hook(frame.params.input as unknown as PluginTransformInput)
          : id === "tests"
            ? await app.command(
                p.occurrenceId,
                p.scope,
                typeof said === "string" ? said : "",
                frame.params.remainingMs,
              )
            : id === "tests.run"
              ? await app.invoke(
                  p.occurrenceId,
                  p.scope,
                  frame.params.input,
                  frame.params.remainingMs,
                  controller.signal,
                )
              : (() => {
                  throw new Refusal("Unknown handler");
                })();
    }
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output,
      },
    } as PluginHostEnvelope);
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result:
        frame.method === "plugin.view.action"
          ? {
              instanceId: p.instanceId,
              invocationId: p.invocationId,
              status: "failed",
              output: null,
            }
          : {
              instanceId: p.instanceId,
              invocationId: p.invocationId,
              status: "failed",
              effects: error instanceof Refusal ? "none" : tracker.effects(p.occurrenceId ?? ""),
              reason: String(error instanceof Refusal ? error.message : error).slice(0, 1024),
            },
    } as PluginHostEnvelope);
  } finally {
    running.delete(p.invocationId);
    if (p.occurrenceId) tracker.finish(p.occurrenceId);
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
      features: [...FEATURES],
      contributionMode: mode,
    });
    if (!("method" in frame)) {
      if (!waiter || !probe.id) throw new Error("Unsolicited response");
      clearTimeout(waiter.timer);
      pending.delete(probe.id);
      if ("error" in frame) waiter.reject(new Error(frame.error.message));
      else waiter.resolve(frame.result);
    } else if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action")
      void handle(frame).catch(fatal);
    else if (frame.method === "plugin.ping")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, nonce: frame.params.nonce, status: "alive" },
      });
    else if (frame.method === "plugin.cancel") {
      running.get(frame.params.invocationId)?.abort();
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
      for (const controller of running.values()) controller.abort();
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
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!workspace) throw new Error("Missing plugin workspace location");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instance = handshake.instance;
  await request("host.ready", { instanceId: instance.instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId: instance.instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.hooks.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["group", "text", "button"],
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
  const host = new Host(instance, tracker.request);
  app = new TestRunner(
    host,
    new Panel(host, described.results[1]),
    workspace,
    new Store(process.env["SYPI_PLUGIN_DATA_DIR"]),
  );
})();
void initialized.catch(fatal);
