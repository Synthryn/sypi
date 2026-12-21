import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethod,
  type PluginHostRequest,
  type PluginHostMethodMap,
  type PluginHostJson,
  isPluginHostPackage,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { Backend, configuration, type Input } from "./backend.ts";
import { workspaceAsk } from "./ask.ts";
import { OBSERVER, READ_HOOK, MAP_HOOK, NOTE_HOOK, declarationsFor } from "./declarations.ts";
import { DIAGNOSTICS_COMMAND, DiagnosticsCommand, FIX_ALL } from "./diagnostics-command.ts";
import { limitsOf } from "./limits.ts";
import { present } from "./present.ts";
import { REWRITE, REWRITE_APPLY, Rewriter } from "./rewriter.ts";
import { EditedFiles, isGlob, matchingFiles } from "./check.ts";
import { ToolNotes } from "./tool-notes.ts";
import { repoMap } from "./repo-map.ts";
import { observerInput, transformInput } from "@synthryn/sypi/sdk/hooks";
import { Changes } from "./changes.ts";
import { APPLY_HANDLERS, Applier } from "./lsp-apply.ts";
import { grammarStore, hostEffect, hostWriter, launchConsent } from "./host-effect.ts";
import { SyntaxRepair, type RepairHost } from "./repair.ts";
import { join } from "node:path";
import { setTypescriptFolder } from "./tsc-binary.ts";
import { disposeTypescript } from "./ts-client.ts";
import { DOWNLOAD_TYPESCRIPT } from "./typescript-panel.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.observation.v1",
  "host.configuration.v1",
] as const;

const settings: unknown = JSON.parse(process.env["SYPI_PLUGIN_SETTINGS"] ?? "null");
const backend = new Backend(configuration(settings));
// The settings the package started with; later changes reach each request through the host.
const initial = (() => {
  try {
    return limitsOf(settings);
  } catch {
    return limitsOf(null);
  }
})();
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
const running = new Map<string, AbortController>();
let work = Promise.resolve();
const send = hostSender((line) => process.stdout.write(line));
let rewriter: Rewriter | undefined;
let applier: Applier | undefined;
let diagnostics: DiagnosticsCommand | undefined;
const edited = new EditedFiles();
const notes = new ToolNotes(backend, edited, new Changes(backend.workspace));
const data = process.env["SYPI_PLUGIN_DATA_DIR"];
// Where the downloaded TypeScript compiler lives; setting it spawns nothing and reads nothing.
setTypescriptFolder(data ? join(data, "typescript") : undefined);
const repair = new SyntaxRepair(backend.workspace, {
  directory: data ? join(data, "grammars") : undefined,
});
/** The fast model and the file write, as host effects of this hook's occurrence. */
const repairHost = (instanceId: string, occurrenceId: string, remainingMs: number): RepairHost => {
  const end = Date.now() + remainingMs;
  const left = () => Math.max(1, end - Date.now());
  return {
    ask: async (text, maxOutputTokens, ms) => {
      const result = await hostEffect(
        tracker.request,
        instanceId,
        occurrenceId,
        { kind: "model.background", text, role: "fast", maxOutputTokens },
        Math.min(ms, left()),
      );
      const answer = (result.value as { text?: unknown } | null)?.text;
      if (result.status !== "completed" || typeof answer !== "string")
        throw new Error(
          `model.background ${result.status}${result.reason ? `: ${result.reason}` : ""}`,
        );
      return answer;
    },
    write: hostWriter(tracker.request, instanceId, occurrenceId, left()),
  };
};
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  // ES2022 does not expose Promise.withResolvers.
  return new Promise((resolve, reject) => {
    const id = `p:intel-${++serial}`;
    const timer = setTimeout(
      () => {
        pending.delete(id);
        reject(new Error("Host deadline"));
      },
      method === "host.effect.execute" ? 120000 : 15000,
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
}
const tracker = trackEffects(request);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const controller of running.values()) controller.abort();
  notes.stop();
  await backend.dispose();
  disposeTypescript();
  process.exit(0);
}
async function invoke(
  frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>,
  controller: AbortController,
) {
  const p = frame.params;
  try {
    await initialized;
    if (stopping || !p.occurrenceId || controller.signal.aborted)
      throw new Error("Cancelled or missing occurrence");
    // Read afresh each time so a changed setting applies to the next request.
    const saved = await request("host.configuration.read", {
      instanceId: p.instanceId,
      occurrenceId: p.occurrenceId,
    });
    const limits = limitsOf(saved.configuration);
    const method = p.handler.id.replace("code.", "");
    const input = p.input as Input;
    let output: PluginHostJson;
    if (method === "diagnostics" && (input.files || isGlob(input.file))) {
      const picked = input.files
        ? { files: input.files }
        : matchingFiles(backend.workspace, input.file ?? "", limits);
      const { file: _glob, ...rest } = input;
      const table = await edited.check(
        backend,
        { ...rest, files: picked.files },
        controller.signal,
        limits,
      );
      output = (
        picked.note
          ? {
              ...table,
              summary: `${String(table["summary"])}; ${picked.note}`.slice(0, 512),
              truncated: true,
            }
          : table
      ) as PluginHostJson;
    } else if (method === "ask") {
      const question = input.question?.trim() ?? "";
      if (!limits.ask) throw new Error("code.ask is turned off in the package settings");
      if (question === "") throw new Error("A question is required");
      const { instanceId, occurrenceId } = p;
      const end = Date.now() + p.remainingMs;
      const host = {
        ask: async (text: string, maxOutputTokens: number, ms: number) => {
          const done = await hostEffect(
            tracker.request,
            instanceId,
            occurrenceId,
            { kind: "model.background", text, role: "fast", maxOutputTokens },
            Math.min(ms, Math.max(1, end - Date.now())),
          );
          const answer = (done.value as { text?: unknown } | null)?.text;
          if (done.status !== "completed" || typeof answer !== "string")
            throw new Error(`model.background ${done.status}`);
          return answer;
        },
      };
      output = await workspaceAsk(backend.workspace, question, host, limits, controller.signal);
    } else {
      // A language server that is not listed in settings starts only once the person agrees, by name.
      const ask = launchConsent(request, p.instanceId, p.occurrenceId, p.remainingMs);
      const store = grammarStore(request, p.instanceId, p.occurrenceId, p.remainingMs);
      const result = await backend.invoke(method, input, controller.signal, limits, ask, store);
      // Every tool declares a typed result the client draws as a card (matches, table, tree or diff).
      output = (
        method === "ast-search" || method === "outline" || method === "servers"
          ? result
          : present(method, input, result, backend.workspace, limits.snippetLines)
      ) as PluginHostJson;
    }
    if (controller.signal.aborted) throw new Error("Cancelled");
    if (Buffer.byteLength(JSON.stringify(output)) > 24000)
      throw new Error("Result exceeds 24000 bytes; narrow the request");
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
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "failed",
        effects: "none",
        reason: String(error).slice(0, 1024),
      },
    });
  } finally {
    running.delete(p.invocationId);
  }
}
/** Rewrite tools and panel presses wait on the person's approval, so they run beside other requests. */
async function rewrite(
  frame: Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>,
) {
  const p = frame.params;
  try {
    await initialized;
    if (stopping || !p.occurrenceId) throw new Error("Cancelled or missing occurrence");
    if (!rewriter || !applier) throw new Error("Missing rewrite view registration");
    const output =
      frame.method === "plugin.view.action"
        ? await rewriter.action(frame.params)
        : APPLY_HANDLERS.includes(frame.params.handler.id)
          ? await applier.invoke(
              p.occurrenceId,
              frame.params.handler.id,
              frame.params.input as Input,
              frame.params.remainingMs,
            )
          : await rewriter.invoke(
              p.occurrenceId,
              frame.params.scope,
              frame.params.handler.id,
              frame.params.input,
              frame.params.remainingMs,
            );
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
      result:
        frame.method === "plugin.invoke"
          ? {
              instanceId: p.instanceId,
              invocationId: p.invocationId,
              status: "failed",
              // Only a write whose outcome the host did not confirm leaves a file in doubt.
              effects: tracker.effects(p.occurrenceId),
              reason: String(error).slice(0, 1024),
            }
          : {
              instanceId: p.instanceId,
              invocationId: p.invocationId,
              status: "failed",
              output: null,
            },
    });
  } finally {
    if (p.occurrenceId) tracker.finish(p.occurrenceId);
  }
}
/** The `/diagnostics` panel buttons: Fix all and Download TypeScript; Stop aborts either like any invocation. */
async function panelAction(frame: Extract<PluginHostRequest, { method: "plugin.view.action" }>) {
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  try {
    await initialized;
    if (stopping || !p.occurrenceId || !diagnostics)
      throw new Error("Cancelled or missing occurrence");
    const output = await diagnostics.action(p, controller.signal);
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
        output: null,
      },
    });
  } finally {
    running.delete(p.invocationId);
    if (p.occurrenceId) tracker.finish(p.occurrenceId);
  }
}
/** `/diagnostics`: the same check as the tool, shown in a panel; the text after the command is its arguments. */
async function command(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  try {
    await initialized;
    if (stopping || !p.occurrenceId || !diagnostics)
      throw new Error("Cancelled or missing occurrence");
    const saved = await request("host.configuration.read", {
      instanceId: p.instanceId,
      occurrenceId: p.occurrenceId,
    });
    const output = await diagnostics.run(
      p.occurrenceId,
      p.scope,
      p.input,
      controller.signal,
      limitsOf(saved.configuration),
    );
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
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "failed",
        effects: "none",
        reason: String(error).slice(0, 1024),
      },
    });
  } finally {
    running.delete(p.invocationId);
  }
}
/**
 * The request hooks: the opt-in workspace map, and the notes about the agent's own file tools (a change
 * is noted before it runs, the note is added to the run's next request). Never fails a request or a call.
 */
async function hook(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  let output: PluginHostJson = { status: "unchanged" };
  try {
    await initialized;
    const input = transformInput(p.input);
    const handler = p.handler.id;
    const wanted =
      (handler === MAP_HOOK &&
        input.phase === "model.before_request" &&
        input.run.kind === "root") ||
      (handler === NOTE_HOOK && input.phase === "model.before_request") ||
      (handler === READ_HOOK &&
        input.phase === "tool.before_effect" &&
        ["read", "edit", "write"].includes(input.tool.kind));
    if (p.occurrenceId && wanted) {
      const saved = await request("host.configuration.read", {
        instanceId: p.instanceId,
        occurrenceId: p.occurrenceId,
      });
      const limits = limitsOf(saved.configuration);
      if (input.phase === "tool.before_effect") {
        notes.watchRead(input.scope, input.tool, limits);
        repair.before(input.scope, input.tool, limits);
      } else if (input.phase === "model.before_request") {
        const text =
          handler === MAP_HOOK
            ? limits.repoMap
              ? await repoMap(backend.workspace, limits)
              : ""
            : [
                await notes.note(
                  input.scope,
                  input.run,
                  input.requestId,
                  limits,
                  controller.signal,
                ),
                await repair.note(
                  input.scope,
                  input.requestId,
                  limits,
                  repairHost(p.instanceId, p.occurrenceId, Math.max(1, p.remainingMs - 1000)),
                  controller.signal,
                ),
              ]
                .filter(Boolean)
                .join("\n");
        if (text && input.instructions.length < 128)
          output = { status: "replaced", value: { instructions: [...input.instructions, text] } };
      }
    }
  } catch (error) {
    process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  } finally {
    running.delete(p.invocationId);
    if (p.occurrenceId) tracker.finish(p.occurrenceId);
  }
  send({
    jsonrpc: "2.0",
    id: frame.id,
    result: { instanceId: p.instanceId, invocationId: p.invocationId, status: "completed", output },
  });
}
/**
 * A finished write or edit: remembered for the run's next request. The window is recorded on arrival,
 * before anything is awaited, so a request made right after cannot miss it; the setting read that
 * follows only starts the file watcher and is tracked so a request waits for it. Never fails the
 * host's delivery.
 */
async function observe(frame: Extract<PluginHostRequest, { method: "plugin.observe" }>) {
  const p = frame.params;
  let reply: { status: "observed" } | { status: "failed"; reason: string } = { status: "observed" };
  try {
    const event = observerInput(p.event);
    if (
      p.occurrenceId &&
      event.phase === "tool.finished" &&
      event.tool &&
      event.context.kind === "operation"
    ) {
      const { scope } = event.context;
      notes.finished(scope, event.tool, Date.now());
      const settled = (async () => {
        await initialized;
        const saved = await request("host.configuration.read", {
          instanceId: p.instanceId,
          occurrenceId: p.occurrenceId,
        });
        notes.sync(limitsOf(saved.configuration));
      })();
      notes.track(scope, settled);
      await settled;
    }
  } catch (error) {
    process.stderr.write(`${String(error).slice(0, 1024)}\n`);
    reply = { status: "failed", reason: String(error).slice(0, 1024) };
  }
  send({
    jsonrpc: "2.0",
    id: frame.id,
    result: { instanceId: p.instanceId, observationId: p.observationId, ...reply },
  });
}
const fail = (error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  void stop();
};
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
        features: [...FEATURES],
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
        running.get(frame.params.invocationId)?.abort();
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "accepted" } });
      } else if (frame.method === "plugin.observe.cancel") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            observationId: frame.params.observationId,
            status: "accepted",
          },
        });
      } else if (frame.method === "plugin.observe") {
        void observe(frame).catch(fail);
      } else if (frame.method === "plugin.shutdown") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        void stop();
      } else if (
        frame.method === "plugin.view.action" &&
        (frame.params.nodeId === FIX_ALL || frame.params.nodeId === DOWNLOAD_TYPESCRIPT)
      ) {
        void panelAction(frame).catch(fail);
      } else if (
        frame.method === "plugin.view.action" ||
        (frame.method === "plugin.invoke" &&
          (frame.params.handler.id === REWRITE ||
            frame.params.handler.id === REWRITE_APPLY ||
            APPLY_HANDLERS.includes(frame.params.handler.id)))
      ) {
        void rewrite(frame).catch(fail);
      } else if (
        frame.method === "plugin.invoke" &&
        [MAP_HOOK, READ_HOOK, NOTE_HOOK].includes(frame.params.handler.id)
      ) {
        void hook(frame).catch(fail);
      } else if (
        frame.method === "plugin.invoke" &&
        frame.params.handler.id === DIAGNOSTICS_COMMAND
      ) {
        void command(frame).catch(fail);
      } else if (frame.method === "plugin.invoke") {
        const controller = new AbortController();
        running.set(frame.params.invocationId, controller);
        work = work.then(() => invoke(frame, controller)).catch(fail);
      }
    }
    if (buffer.length > 65536) throw new Error("Host frame overflow");
  } catch (error) {
    fail(error);
  }
});
process.stdin.on("end", () => void stop());
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
// The before-call hook is registered only when the package starts with `outlineOnRead` or `syntaxRepair` on (the host cannot
// re-attach a withdrawn hook), so turning either setting on takes effect when the package restarts.
const declared = declarationsFor(initial.outlineOnRead || initial.syntaxRepair, initial.ask);
const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!isPluginHostPackage(pkg) || !revision) throw new Error("Missing trusted bootstrap identity");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  const instanceId = handshake.instance.instanceId;
  await request("host.ready", { instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.hooks.v1",
        "contribution.observers.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["text", "group", "button", "diff"],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  mode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId,
    expectedRegistryRevision: revision,
    mutations: declared.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
  const registration = (id: string) => {
    const found = described.results[declared.findIndex((item) => item.contributionId === id)];
    if (!found) throw new Error(`Missing registration ${id}`);
    return found;
  };
  const view = registration("rewrite-view");
  rewriter = new Rewriter(handshake.instance, tracker.request, view, backend.workspace);
  applier = new Applier(handshake.instance, tracker.request, backend);
  const shown = registration("diagnostics-view");
  diagnostics = new DiagnosticsCommand(handshake.instance, tracker.request, shown, backend, edited);
  const observer = registration(OBSERVER);
  await request("host.events.subscribe", {
    instanceId,
    registrationId: observer.registrationId,
    expectedRevision: observer.revision,
    remainingMs: 30000,
  });
  // Watching starts with the package when a check is on; each request and finished call re-reads the setting.
  notes.sync(initial);
})();
void initialized.catch(fail);
