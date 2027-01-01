import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { spawn, execFileSync } from "node:child_process";
const mode = process.argv[2] ?? "echo";
const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? process.argv[3] ?? "null");
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const reply = (request, result) => send({ jsonrpc: "2.0", id: request.id, result });
if (mode === "migrate" || mode === "migrate-fail" || mode === "migrate-held") {
  const context = JSON.parse(process.env["SYPI_PLUGIN_STATE_MIGRATION"]);
  if (mode === "migrate-fail") throw new Error("developer migration refused before changing data");
  for (const { path } of context.documents) {
    const document = JSON.parse(readFileSync(path, "utf8"));
    document.value = `migrated: ${document.value}`;
    writeFileSync(path, JSON.stringify(document));
  }
  for (const { path } of context.directories) {
    const value = readFileSync(`${path}/migration-input.txt`, "utf8");
    writeFileSync(`${path}/migration-input.txt`, `migrated: ${value}`);
  }
  if (mode === "migrate-held") {
    const directory = context.directories[0]?.path;
    if (!directory) throw new Error("migration synchronization directory missing");
    const release = `${directory}/migration-release`;
    writeFileSync(`${directory}/migration-ready`, "ready");
    // Poll: fs.watch can drop events under heavy host load; the release file is the authority.
    while (!existsSync(release)) await new Promise((resolve) => setTimeout(resolve, 25));
  }
} else if (mode === "runtime-parent") {
  const { startOwnedSession } =
    await import("../../../packages/runtime/src/commands/process-runner.ts");
  startOwnedSession({
    executable: process.execPath,
    argv: ["-e", "process.exit(0)"],
    cwd: process.cwd(),
    env: { NODE_OPTIONS: "--inspect-brk=0" },
    deadlineMs: 60_000,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
    maxPendingStdinBytes: 16,
    onStderr: (chunk) => {
      if (!chunk.toString().includes("Debugger listening")) return;
      const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
      const anchor = rows
        .split("\n")
        .map((row) => row.trim().split(/\s+/).map(Number))
        .find(([, parent]) => parent === process.pid);
      process.stdout.write(`runtime-ready:${anchor?.[0]}\n`);
    },
  });
} else if (mode === "runner-echo") {
  process.stdin.once("data", (bytes) => {
    process.stdout.write(bytes);
    process.exitCode = 0;
    process.stdin.destroy();
  });
} else if (mode === "runner-blocked") {
  let count = 0;
  // Alive until its owner ends it; the exit is only an orphan guard, far past any test.
  const watchdog = setTimeout(() => process.exit(2), 60_000);
  process.on("SIGUSR1", () => {
    clearTimeout(watchdog);
    process.stdin.on("data", (bytes) => {
      count += bytes.length;
    });
    process.stdin.on("end", () => {
      process.stdout.write(`eof:${count}\n`);
    });
    process.stdin.resume();
  });
  process.stdout.write(`blocked:${process.pid}\n`);
} else if (mode === "orphan" || mode === "orphan-grace") {
  const code =
    mode === "orphan-grace"
      ? "require('node:fs').closeSync(1);require('node:fs').closeSync(2);process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),100));"
      : "process.on('SIGTERM',()=>{});";
  const child = spawn(
    process.execPath,
    ["-e", `${code}setTimeout(()=>process.exit(2),60000);process.send(process.pid);`],
    { stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  child.once("message", (pid) => {
    process.stdout.write(`descendant-ready:${pid}\n`, () => process.exit(0));
  });
} else if (mode === "route") {
  const declarations = JSON.parse(process.argv[4]);
  const contributionMode = JSON.parse(process.argv[5]);
  const pending = new Map();
  const held = new Map();
  const heldHooks = new Map();
  const heldResults = new Map();
  const heldEffects = new Map();
  const effectBarriers = new Map();
  const effectBarrier = (key) => {
    if (!effectBarriers.has(key)) {
      let ready, release;
      effectBarriers.set(key, {
        admitted: new Promise((resolve) => {
          ready = resolve;
        }),
        released: new Promise((resolve) => {
          release = resolve;
        }),
        ready: (value) => ready(value),
        release: () => release(),
      });
    }
    return effectBarriers.get(key);
  };
  const observations = [];
  const closed = [];
  let serial = 0;
  let instanceId;
  let registrations;
  const { promise: registration, resolve: resolveRegistration } = Promise.withResolvers();
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = `p:route-${++serial}`;
      pending.set(id, { resolve, reject });
      send({ jsonrpc: "2.0", id, method, params });
    });
  const completed = (frame) =>
    reply(frame, {
      instanceId,
      invocationId: frame.params.invocationId,
      status: "completed",
      output: declarations.some(
        (descriptor) =>
          descriptor.kind === "tool" && descriptor.handler.id === frame.params.handler.id,
      )
        ? { marker: "executed" }
        : {
            scope: frame.params.scope,
            input: frame.params.input?.saturate ? null : frame.params.input,
            observations,
            closed,
          },
    });
  const observe = (frame) =>
    reply(frame, {
      instanceId,
      observationId: frame.params.observationId,
      status: "observed",
    });
  // Publishes the package's view as a panel in the occurrence's scope.
  const publishPanel = async (scope, occurrenceId) => {
    const index = declarations.findIndex((descriptor) => descriptor.kind === "view");
    const descriptor = declarations[index];
    const record = registrations[index];
    const admitted = await request("host.effect.admit", {
      instanceId,
      occurrenceId,
      remainingMs: 10000,
      effect: {
        kind: "presentation.publish",
        registrationId: record.registrationId,
        expectedRevision: record.revision,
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
              configRevision: scope.configRevision,
              generation: scope.generation,
              runId: scope.runId,
            },
            scope: {
              pluginId: "managed",
              pluginGeneration: scope.generation,
              viewId: descriptor.viewId,
              viewRevision: "observed",
            },
            requiredInteractions: descriptor.requiredInteractions,
            fallback: descriptor.fallback,
            root: descriptor.root,
          },
        },
      },
    });
    await request("host.effect.execute", {
      instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: 10000,
    });
  };
  const effect = async (frame) => {
    const admitted = await request("host.effect.admit", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      remainingMs: 10000,
      effect:
        frame.params.event?.relatedId === "consent-write"
          ? {
              kind: "state.compare-exchange",
              key: frame.params.event.eventId,
              expectedRevision: null,
              value: "observed",
            }
          : frame.params.input?.destination
            ? {
                kind: "network.request",
                destinationId: frame.params.input.destination,
                destinationRevision: "destination-v1",
                method: "GET",
                headers: {},
                body: "",
              }
            : { kind: "state.read", key: frame.params.observationId ?? frame.params.invocationId },
    });
    return await request("host.effect.execute", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: 10000,
    });
  };
  send({
    jsonrpc: "2.0",
    id: "p:handshake",
    method: "host.handshake",
    params: {
      protocols: [{ major: 1, minor: 1 }],
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      package: pkg,
      requiredFeatures: [
        "host.supervision.v1",
        "host.effects.v1",
        "host.observation.v1",
        "host.contributions.v1",
      ],
      optionalFeatures: ["host.child-work.v1"],
      limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
    },
  });
  createInterface({ input: process.stdin }).on("line", (line) => {
    void (async () => {
      const frame = JSON.parse(line);
      if (frame.id === "p:handshake") {
        if (frame.error) throw new Error(`handshake refused: ${frame.error.message}`);
        instanceId = frame.result.instance.instanceId;
        await request("host.ready", { instanceId, status: "ready" });
        const negotiated = await request("host.contributions.negotiate", {
          instanceId,
          handshake: {
            protocols: [contributionMode.protocol],
            requiredFeatures: contributionMode.features,
            optionalFeatures: [],
            requiredInteractions: [],
            optionalInteractions: contributionMode.interactions,
            limits: contributionMode.limits,
          },
        });
        if (negotiated.negotiation.status !== "selected")
          throw new Error(`contribution negotiation refused: ${negotiated.negotiation.reason}`);
        const described = await request("host.contributions.describe", {
          instanceId,
          expectedRegistryRevision: process.env["SYPI_PLUGIN_REGISTRY_REVISION"] ?? process.argv[6],
          mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
        });
        if (described.status !== "described") throw new Error(described.reason);
        registrations = described.results;
        for (let index = 0; index < declarations.length; index++) {
          if (!["observer", "session-event"].includes(declarations[index].kind)) continue;
          await request("host.events.subscribe", {
            instanceId,
            registrationId: described.results[index].registrationId,
            expectedRevision: described.results[index].revision,
            remainingMs: 30000,
          });
        }
        resolveRegistration();
      } else if (!frame.method && pending.has(frame.id)) {
        const waiter = pending.get(frame.id);
        pending.delete(frame.id);
        if (frame.error) waiter.reject(new Error(frame.error.message));
        else waiter.resolve(frame.result);
      } else if (frame.method === "plugin.invoke") {
        if (frame.params.handler.id === "blocked-result") {
          heldResults.set(frame.params.invocationId, frame);
          return;
        }
        // Registration acknowledgement and invocation may arrive in the same input batch.
        await registration;
        const transform = declarations.find(
          (descriptor) =>
            descriptor.kind === "transforming-hook" &&
            descriptor.phase !== "tool.after_result" &&
            descriptor.handler.id === frame.params.handler.id,
        );
        if (transform) {
          // Deterministic request transforms: tag instructions, refuse or redirect reads.
          const input = frame.params.input;
          if (transform.contributionId === "fail-transform") {
            reply(frame, {
              instanceId,
              invocationId: frame.params.invocationId,
              status: "failed",
              reason: "Synthetic transform error",
            });
            return;
          }
          const output =
            transform.phase === "message.before_request"
              ? {
                  status: "replaced",
                  value: {
                    messages: input.messages.map((message) => ({
                      ...message,
                      text: `${message.text}\n[message-tag]`,
                    })),
                  },
                }
              : transform.phase === "model.before_request"
                ? {
                    status: "replaced",
                    value: {
                      instructions: transform.contributionId.startsWith("replace-")
                        ? [`[${transform.contributionId}]`]
                        : input.instructions.map(
                            (text) => `${text}\n[${transform.contributionId}]`,
                          ),
                      ...(transform.contributionId === "add-tools"
                        ? { tools: [{ kind: "core", id: "not-admitted" }] }
                        : {}),
                    },
                  }
                : transform.contributionId.startsWith("refuse")
                  ? { status: "refused", reason: "policy" }
                  : input.tool.kind === "read"
                    ? {
                        status: "replaced",
                        value: { tool: { ...input.tool, path: "redirected.txt" } },
                      }
                    : { status: "unchanged" };
          const answer = () =>
            reply(frame, {
              instanceId,
              invocationId: frame.params.invocationId,
              status: "completed",
              output,
            });
          // Held until the host cancels, so a test can stop the turn or time out while the hook runs.
          if (input.instructions?.some((text) => text.includes("Hold.")))
            heldHooks.set(frame.params.invocationId, answer);
          else answer();
          return;
        }
        if (
          declarations.some(
            (descriptor) =>
              (descriptor.kind === "loop" && descriptor.handler.id === frame.params.handler.id) ||
              (descriptor.kind === "provider" &&
                [descriptor.prepare.id, descriptor.complete.id].includes(frame.params.handler.id)),
          )
        ) {
          const { customize } = await import("./customization.mjs");
          const output = await customize(frame, request, instanceId);
          reply(frame, {
            instanceId,
            invocationId: frame.params.invocationId,
            status: "completed",
            output,
          });
          return;
        }
        if (frame.params.input?.arguments?.effectBarrier) {
          const result = await effectBarrier(frame.params.input.arguments.effectBarrier).admitted;
          reply(frame, {
            instanceId,
            invocationId: frame.params.invocationId,
            status: "completed",
            output: result,
          });
          return;
        }
        if (frame.params.input?.arguments?.releaseEffect) {
          effectBarrier(frame.params.input.arguments.releaseEffect).release();
          completed(frame);
          return;
        }
        const told = frame.params.input?.arguments?.tell;
        if (told) {
          send({ jsonrpc: "2.0", method: told.method, params: { instanceId, ...told.params } });
          completed(frame);
          return;
        }
        if (frame.params.input?.arguments?.publishPanel) {
          await publishPanel(frame.params.scope, frame.params.occurrenceId);
          completed(frame);
          return;
        }
        const requested = frame.params.input?.request ?? frame.params.input?.arguments?.request;
        if (requested) {
          const { method, params } = requested;
          try {
            let result = await request(method, {
              instanceId,
              ...(method.startsWith("host.effect.")
                ? { occurrenceId: frame.params.occurrenceId }
                : {}),
              ...params,
            });
            if (requested.execute) {
              const execute = {
                instanceId,
                occurrenceId: frame.params.occurrenceId,
                actionId: result.actionId,
                actionRevision: result.actionRevision,
                remainingMs: 10000,
              };
              const first = await request("host.effect.execute", execute);
              const repeated = await request("host.effect.execute", execute).catch((error) => ({
                error: error.message,
              }));
              result = [first, repeated];
            }
            if (requested.holdEffect) {
              const barrier = effectBarrier(requested.holdEffect);
              const heldEffect = { frame, barrier, cancelled: false };
              heldEffects.set(frame.params.invocationId, heldEffect);
              barrier.ready(result);
              await barrier.released;
              heldEffects.delete(frame.params.invocationId);
              if (heldEffect.cancelled) return;
              result = await request("host.effect.execute", {
                instanceId,
                occurrenceId: frame.params.occurrenceId,
                actionId: result.actionId,
                actionRevision: result.actionRevision,
                remainingMs: 10000,
              });
            }
            reply(frame, {
              instanceId,
              invocationId: frame.params.invocationId,
              status: "completed",
              output: { result },
            });
          } catch (error) {
            reply(frame, {
              instanceId,
              invocationId: frame.params.invocationId,
              status: "completed",
              output: { error: error.message },
            });
          }
          return;
        }
        if (frame.params.input?.marker?.startsWith("child-")) {
          const { exerciseChildren } = await import("./child-work.mjs");
          const marker = await exerciseChildren(frame, request, instanceId);
          reply(frame, {
            instanceId,
            invocationId: frame.params.invocationId,
            status: "completed",
            output: { marker },
          });
          return;
        }
        if (frame.params.input?.nested === true) await effect(frame);
        if (frame.params.input === "release") {
          for (const original of held.values()) {
            if (original.method === "plugin.observe") observe(original);
            else completed(original);
          }
          held.clear();
        }
        if (frame.params.input?.arguments?.hold) {
          held.set(frame.params.invocationId, frame);
          await effect(frame);
        } else completed(frame);
      } else if (frame.method === "plugin.observe") {
        observations.push({
          observationId: frame.params.observationId,
          occurrenceId: frame.params.occurrenceId,
          subscriptionId: frame.params.subscriptionId,
          sequence: frame.params.sequence,
          event: frame.params.event,
          origin: frame.params.origin,
        });
        if (frame.params.event.relatedId === "publish-config") {
          await publishPanel(frame.params.event.context.scope, frame.params.occurrenceId);
          observe(frame);
          return;
        }
        // Opens a page that names the session, which asks first.
        const opens = declarations.some(
          ({ kind, phase, handler }) =>
            kind === "session-event" && phase === frame.params.event.phase && handler.id === "open",
        );
        if (opens) {
          const { occurrenceId, event } = frame.params;
          const url = `https://example.com/${event.context.sessionId}`;
          const scope = { instanceId, occurrenceId, remainingMs: 10000 };
          const { actionId, actionRevision } = await request("host.effect.admit", {
            ...scope,
            effect: { kind: "url.open", url },
          });
          const execute = { ...scope, actionId, actionRevision };
          await request("host.effect.execute", execute).catch(() => undefined); // when denied
          observe(frame);
          return;
        }
        if (frame.params.event.relatedId === "hold") {
          held.set(frame.params.observationId, frame);
          await effect(frame);
        } else {
          const result = await effect(frame);
          observations.find((item) => item.observationId === frame.params.observationId).result =
            result;
          observe(frame);
        }
      } else if (frame.method === "plugin.cancel" && heldHooks.has(frame.params.invocationId)) {
        reply(frame, { instanceId, invocationId: frame.params.invocationId, status: "accepted" });
        heldHooks.get(frame.params.invocationId)();
        heldHooks.delete(frame.params.invocationId);
      } else if (frame.method === "plugin.cancel" && heldEffects.has(frame.params.invocationId)) {
        const heldEffect = heldEffects.get(frame.params.invocationId);
        heldEffect.cancelled = true;
        reply(frame, { instanceId, invocationId: frame.params.invocationId, status: "accepted" });
        reply(heldEffect.frame, {
          instanceId,
          invocationId: frame.params.invocationId,
          status: "cancelled",
          effects: "none",
        });
        heldEffect.barrier.release();
      } else if (frame.method === "plugin.cancel" && heldResults.has(frame.params.invocationId)) {
        reply(frame, { instanceId, invocationId: frame.params.invocationId, status: "accepted" });
        const original = heldResults.get(frame.params.invocationId);
        heldResults.delete(frame.params.invocationId);
        writeFileSync(
          process.argv[7],
          JSON.stringify({
            runId: original.params.scope.runId,
            reference: original.params.input.reference,
          }),
        );
        reply(original, {
          instanceId,
          invocationId: original.params.invocationId,
          status: "failed",
          effects: "none",
          reason: "explicitly cancelled",
        });
      } else if (frame.method === "plugin.observe.cancel") {
        const original = held.get(frame.params.observationId);
        held.delete(frame.params.observationId);
        reply(frame, {
          instanceId,
          observationId: frame.params.observationId,
          status: original ? "accepted" : "already-terminal",
        });
        if (original)
          reply(original, {
            instanceId,
            observationId: frame.params.observationId,
            status: "cancelled",
          });
      } else if (frame.method === "host.events.closed") closed.push(frame.params);
      else if (frame.method === "plugin.view.action")
        reply(frame, {
          instanceId,
          invocationId: frame.params.invocationId,
          status: "completed",
          output: frame.params.value,
        });
      else if (frame.method === "plugin.ping")
        reply(frame, { instanceId, nonce: frame.params.nonce, status: "alive" });
      else if (frame.method === "plugin.shutdown") {
        reply(frame, { instanceId, status: "accepted" });
        process.exit(0);
      }
    })().catch((error) => {
      process.stderr.write(`${error.stack}\n`);
      process.exit(2);
    });
  });
} else {
  const waiting = new Map();
  let instanceId;
  send({
    jsonrpc: "2.0",
    id: "p:handshake",
    method: "host.handshake",
    params: {
      protocols: [{ major: 1, minor: 0 }],
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      package: pkg,
      requiredFeatures: ["host.supervision.v1"],
      optionalFeatures: [],
      limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
    },
  });
  createInterface({ input: process.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    if (request.id === "p:handshake") {
      instanceId = request.result.instance.instanceId;
      send({
        jsonrpc: "2.0",
        id: "p:ready",
        method: "host.ready",
        params: { instanceId, status: "ready" },
      });
    } else if (request.method === "plugin.job.stop") {
      // A stop for a job the package registered: it reports its own end.
      send({
        jsonrpc: "2.0",
        method: "plugin.job.update",
        params: {
          instanceId,
          jobId: request.params.jobId,
          status: "cancelled",
          append: "stopped\n",
        },
      });
    } else if (request.method === "plugin.channel.reply") {
      // A channel reply: the package sends it straight back so a test sees both directions.
      send({
        jsonrpc: "2.0",
        method: "plugin.channel.send",
        params: { instanceId, channelId: request.params.channelId, data: request.params.text },
      });
    } else if (request.method === "plugin.invoke") {
      if (request.params.input === "channel" || request.params.input === "channel-spoof")
        send({
          jsonrpc: "2.0",
          method: "plugin.channel.inbound",
          params: {
            instanceId: request.params.input === "channel" ? instanceId : "someone-else",
            channelId: "chat",
            sender: "U1",
            conversation: "D1",
            text: "hello",
          },
        });
      if (request.params.input === "report")
        send({
          jsonrpc: "2.0",
          method: "plugin.job.update",
          params: { instanceId, jobId: "t1", append: "output\n" },
        });
      if (mode === "malformed") process.stdout.write("not-json\n");
      else if (mode === "crash") process.exit(7);
      else if (mode === "delayed")
        setTimeout(
          () =>
            reply(request, {
              instanceId,
              invocationId: request.params.invocationId,
              status: "completed",
              output: request.params.input,
            }),
          120,
        );
      else if (request.params.input?.outputBytes) void sendLongOutput(request);
      else if (request.params.input === "invalid-output")
        // Sent past the shared sender: a fraction is not host JSON.
        reply(request, {
          instanceId,
          invocationId: request.params.invocationId,
          status: "completed",
          output: { ratio: 0.5 },
        });
      else if (request.params.input === "failed-after-effect")
        reply(request, {
          instanceId,
          invocationId: request.params.invocationId,
          status: "failed",
          effects: "known",
          reason: "stopped halfway",
        });
      else if (mode === "hang" || request.params.input === "wait")
        waiting.set(request.params.invocationId, request);
      else
        reply(request, {
          instanceId,
          invocationId: request.params.invocationId,
          status: "completed",
          output: request.params.input,
        });
    } else if (request.method === "plugin.cancel") {
      reply(request, { instanceId, invocationId: request.params.invocationId, status: "accepted" });
      const original = waiting.get(request.params.invocationId);
      reply(original, {
        instanceId,
        invocationId: original.params.invocationId,
        status: "completed",
        output: "late",
      });
    } else if (request.method === "plugin.ping" && mode !== "hang") {
      reply(request, { instanceId, nonce: request.params.nonce, status: "alive" });
    } else if (request.method === "plugin.shutdown" && mode !== "hang") {
      reply(request, { instanceId, status: "accepted" });
      process.exit(0);
    }
  });
}

// The shared sender refuses what fits no frame; a package then reports the failure. Imported here
// because tests copy this file away from the packages.
async function sendLongOutput(request) {
  const { hostSender } = await import("../../../packages/plugin-sdk/src/send.ts");
  const sdkSend = hostSender((line) => process.stdout.write(line));
  const { instanceId, invocationId, input } = request.params;
  const settle = (result) =>
    sdkSend({ jsonrpc: "2.0", id: request.id, result: { instanceId, invocationId, ...result } });
  try {
    settle({ status: "completed", output: { text: "x".repeat(input.outputBytes) } });
  } catch (error) {
    settle({ status: "failed", effects: "unknown", reason: error.message });
  }
}
