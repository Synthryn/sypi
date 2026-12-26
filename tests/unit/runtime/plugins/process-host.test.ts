import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  ProcessPluginHost,
  type PluginInvocationResult,
} from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import type { PluginHostScope } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import { eventually } from "../../../helpers/eventually.ts";

const node = realpathSync(process.execPath);
const fixture = fileURLToPath(
  new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
);
const pythonFixture = fileURLToPath(
  new URL("../../../fixtures/protocol-peer/peer.py", import.meta.url),
);
const pkg = {
  origin: "fixture",
  id: "echo",
  version: { major: 0, minor: 1, patch: 0 },
  digest: "fixture-digest",
};
const handler = { id: "echo", inputContract: "json-v1", outputContract: "json-v1" };
const validators = { input: () => true, output: () => true };
const scope: PluginHostScope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};

async function peers(
  run: (start: (mode: string, python?: boolean) => Promise<ProcessPluginHost>) => Promise<void>,
  handlerValidators = validators,
) {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-live-"));
  const hosts: ProcessPluginHost[] = [];
  const ledger = new PluginHostReservationModel();
  try {
    await run(async (mode, python = false) => {
      const host = await ProcessPluginHost.start({
        executable:
          mode === "unavailable"
            ? "/unavailable/plugin"
            : python
              ? realpathSync("/usr/bin/python3")
              : node,
        argv: python
          ? [pythonFixture, "--live", JSON.stringify(pkg)]
          : [fixture, mode, JSON.stringify(pkg)],
        cwd: realpathSync(root),
        env: {},
        stateRoot: root,
        instance: {
          runtimeId: "runtime",
          instanceId: `instance-${hosts.length}`,
          profileId: "profile",
          generation: "generation",
          configRevision: "config",
          stateNamespace: "state",
          package: pkg,
        },
        grants: { revision: "grants", actions: ["handler.invoke", "operation.cancel-own"] },
        readiness: {
          packageCompatible: true,
          currentAuthority: true,
          registrationValidators: true,
        },
        handlers:
          mode === "invalid-handler"
            ? [
                { handler, validators },
                { handler, validators },
              ]
            : [{ handler, validators: handlerValidators }],
        ledger,
      });
      hosts.push(host);
      await host.ready;
      return host;
    });
  } finally {
    await Promise.allSettled(hosts.map((host) => host.shutdown("failed")));
    for (const host of hosts) {
      const result = await host.completed;
      expect(["complete", "not_started"]).toContain(result.cleanup.status);
    }
    await rm(root, { recursive: true, force: true });
  }
}

it("supervised peer becomes ready and retires owned work without blocking another session", async () => {
  await peers(async (start) => {
    const hung = await start("hang");
    const healthy = await start("echo");
    const stopping = hung.shutdown();
    expect(await healthy.invoke("good", scope, handler, "hello")).toEqual({
      status: "completed",
      output: "hello",
    });
    expect((await stopping).cleanup.status).toBe("complete");
    expect((await healthy.shutdown()).cleanup.status).toBe("complete");
    expect(healthy.stateDirectory).toBe(hung.stateDirectory);
  });
});

it("malformed peer output fails closed and settles in-flight invocation as unknown", async () => {
  await peers(async (start) => {
    const host = await start("malformed");
    expect(await host.invoke("bad", scope, handler, "go")).toEqual({ status: "unknown" });
    expect((await host.completed).cleanup.status).toBe("complete");
  });
});

it("long results complete and an undeliverable one fails its call alone", async () => {
  await peers(async (start) => {
    const host = await start("echo");
    for (const outputBytes of [15_000, 17_000, 45_000])
      expect(await host.invoke(`b${outputBytes}`, scope, handler, { outputBytes })).toEqual({
        status: "completed",
        output: { text: "x".repeat(outputBytes) },
      });
    expect(await host.invoke("over", scope, handler, { outputBytes: 70_000 })).toMatchObject({
      status: "failed",
      effects: "known",
      reason: expect.stringContaining("65536 byte frame limit"),
    });
    expect(await host.invoke("invalid", scope, handler, "invalid-output")).toMatchObject({
      status: "failed",
      effects: "known",
      reason: expect.stringContaining("not delivered"),
    });
    // A handler that failed after an effect is not a lost output: the call must not look retryable.
    expect(await host.invoke("partial", scope, handler, "failed-after-effect")).toMatchObject({
      status: "unknown",
      effects: "known",
      reason: "stopped halfway",
    });
    expect(await host.invoke("after", scope, handler, "hello")).toEqual({
      status: "completed",
      output: "hello",
    });
  });
});

it("crashed peer reports failure and retires only its own process group", async () => {
  await peers(async (start) => {
    const host = await start("crash");
    const healthy = await start("echo");
    expect(await host.invoke("crash", scope, handler, "go")).toEqual({ status: "unknown" });
    expect((await host.completed).exitCode).toBe(7);
    expect((await host.completed).cleanup.status).toBe("complete");
    expect(await healthy.invoke("alive", scope, handler, 42)).toEqual({
      status: "completed",
      output: 42,
    });
  });
});

it("says a crashed plugin crashed and a hung one stopped responding", async () => {
  await peers(async (start) => {
    const crashed = await start("crash");
    await crashed.invoke("boom", scope, handler, "go");
    const hung = await start("echo");
    await hung.invoke("never", scope, handler, "wait", 300);
    expect(await crashed.lostReason()).toMatch(/^The plugin crashed;/u);
    expect(await hung.lostReason()).toMatch(/^The plugin stopped responding/u);
  });
});

it("cancelled invocation is fenced against late reply", async () => {
  await peers(async (start) => {
    const host = await start("echo");
    const result = host.invoke("cancel", scope, handler, "wait");
    host.cancel("cancel", scope);
    expect(await result).toEqual({ status: "unknown" });
    expect(await host.invoke("next", scope, handler, "ok")).toEqual({
      status: "completed",
      output: "ok",
    });
  });
});

it("a process plugin's resources are read from its whole process group", async () => {
  await peers(async (start) => {
    const host = await start("echo");
    expect(host.pid).toBeGreaterThan(0);
    expect(await host.usage()).toEqual({ groups: [host.pid] });
  });
});

it("python peer registers invokes and cancels through the same host", async () => {
  await peers(async (start) => {
    const host = await start("echo", true);
    expect(await host.invoke("python", scope, handler, { value: 12 })).toEqual({
      status: "completed",
      output: { value: 12 },
    });
    const cancelled = host.invoke("cancel", scope, handler, "wait");
    host.cancel("cancel", scope);
    expect(await cancelled).toEqual({ status: "cancelled", effects: "none" });
    expect((await host.shutdown()).cleanup.status).toBe("complete");
  });
});

it("wire saturation refuses atomically and capacity recovers", async () => {
  await peers(async (start) => {
    const host = await start("echo");
    const calls = Array.from({ length: 6 }, (_, id) =>
      host.invoke(`call-${id}`, scope, handler, id),
    );
    expect(() => host.invoke("refused", scope, handler, 7)).toThrow("wire slots");
    expect(await Promise.all(calls)).toEqual(
      Array.from({ length: 6 }, (_, output) => ({ status: "completed", output })),
    );
    expect(await host.invoke("refused", scope, handler, 7)).toEqual({
      status: "completed",
      output: 7,
    });
    expect((await host.shutdown()).cleanup.status).toBe("complete");
  });
});

it("byte saturation refuses without stranding admission and the permitted invocation completes", async () => {
  await peers(async (start) => {
    const host = await start("echo");
    const input = Array.from({ length: 50 }, () => "x".repeat(1024));
    const permitted = host.invoke("permitted", scope, handler, input);
    expect(() => host.invoke("refused-bytes", scope, handler, input)).toThrow("backpressure");
    expect(await permitted).toEqual({ status: "completed", output: input });
    // Reusing the refused identity proves no invocation or waiter survived refusal.
    expect(await host.invoke("refused-bytes", scope, handler, "recovered")).toEqual({
      status: "completed",
      output: "recovered",
    });
    expect((await host.shutdown()).cleanup.status).toBe("complete");
  });
});

it("reentrant validation samples capacity after the nested invocation and leaves refused identity reusable", async () => {
  let host: ProcessPluginHost;
  let nested: Promise<PluginInvocationResult> | undefined;
  let validating = false;
  const input = Array.from({ length: 50 }, () => "x".repeat(1024));
  const reentrant = {
    input: () => {
      if (!validating && !nested) {
        validating = true;
        try {
          nested = host.invoke("nested", scope, handler, input);
        } finally {
          validating = false;
        }
      }
      return true;
    },
    output: () => true,
  };
  await peers(async (start) => {
    host = await start("echo");
    expect(() => host.invoke("outer", scope, handler, input)).toThrow("backpressure");
    expect(await nested).toEqual({ status: "completed", output: input });
    expect(await host.invoke("outer", scope, handler, "recovered")).toEqual({
      status: "completed",
      output: "recovered",
    });
  }, reentrant);
});

it("construction failure releases shared admission", async () => {
  await peers(async (start) => {
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(start("invalid-handler")).rejects.toThrow("invalid model handler registration");
    const healthy = await start("echo");
    expect(await healthy.invoke("good", scope, handler, "ok")).toEqual({
      status: "completed",
      output: "ok",
    });
    expect((await healthy.shutdown()).cleanup.status).toBe("complete");
  });
});

it("not-started failure releases shared admission", async () => {
  await peers(async (start) => {
    for (let attempt = 0; attempt < 5; attempt++)
      await expect(start("unavailable")).rejects.toThrow("plugin exited");
    const healthy = await start("echo");
    expect(await healthy.invoke("good", scope, handler, "ok")).toEqual({
      status: "completed",
      output: "ok",
    });
    expect((await healthy.shutdown()).cleanup.status).toBe("complete");
  });
});

it("a settled host stops polling at the busy rate and a new call is checked promptly again", async () => {
  await peers(async (start) => {
    const host = await start("echo");
    await host.invoke("settle", scope, handler, "one");
    const spy = vi.spyOn(globalThis, "setTimeout");
    try {
      await eventually(() => expect(spy.mock.calls.map(([, ms]) => ms)).toContain(1000));
      expect(spy.mock.calls.filter(([, ms]) => ms === 50)).toHaveLength(0);
      spy.mockClear();
      await host.invoke("again", scope, handler, "two");
      expect(spy.mock.calls.some(([, ms]) => ms === 50)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

it("draining preserves pending work across ticks and explicit failure cancels", async () => {
  await peers(async (start) => {
    const host = await start("delayed");
    const call = host.invoke("draining", scope, handler, "kept");
    const shutdown = host.shutdown();
    expect(await call).toEqual({ status: "completed", output: "kept" });
    expect((await shutdown).cleanup.status).toBe("complete");
    const hung = await start("hang");
    const cancelled = hung.invoke("stopped", scope, handler, "wait");
    const draining = hung.shutdown();
    const stopped = hung.shutdown("failed");
    expect(await cancelled).toEqual({ status: "unknown" });
    expect((await stopped).cleanup.status).toBe("complete");
    expect(await draining).toBe(await stopped);
  });
});

it("wall-clock reversal does not corrupt invocation or failure handling", async () => {
  await peers(async (start) => {
    let wall = 200000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => wall--);
    try {
      const healthy = await start("echo");
      expect(await healthy.invoke("good", scope, handler, "ok")).toEqual({
        status: "completed",
        output: "ok",
      });
      const malformed = await start("malformed");
      expect(await malformed.invoke("bad", scope, handler, "go")).toEqual({ status: "unknown" });
      expect((await malformed.completed).cleanup.status).toBe("complete");
    } finally {
      clock.mockRestore();
    }
  });
});

it("bidirectional effects complete with 64-byte identifiers and reserved cancellation capacity", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-duplex-"));
  const submitted: string[] = [];
  let waiting = 0;
  const effects = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "desktop.submit": {
        capMs: 60_000,
        async prepare(effect, context) {
          if (effect.kind === "desktop.submit" && effect.body === "blocked") {
            waiting++;
            await new Promise<void>((resolve) => {
              context.signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          return {
            async dispatch() {
              if (effect.kind !== "desktop.submit") throw new Error("wrong effect");
              submitted.push(effect.body);
              return { status: "submitted" };
            },
            release() {},
          };
        },
      },
    },
  );
  // The peer cannot complete its callback until its independent host request settles.
  const code = `
    const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
    const pkg = ${JSON.stringify(pkg)};
    let instanceId, invocation;
    const blocked = [];
    send({jsonrpc:"2.0",id:"p:handshake",method:"host.handshake",params:{
      protocols:[{major:1,minor:1}],applicationVersion:{major:0,minor:1,patch:0},
      package:pkg,requiredFeatures:["host.supervision.v1","host.effects.v1"],
      optionalFeatures:["host.observation.v1","host.contributions.v1"],limits:{frameBytes:65536,nesting:16,identifierBytes:64,collectionEntries:128}}});
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const frame = JSON.parse(line);
      if(frame.id === "p:handshake") {
        if(JSON.stringify(frame.result.features) !== JSON.stringify(["host.supervision.v1","host.effects.v1"]))
          throw new Error("host advertised unimplemented routes");
        instanceId = frame.result.instance.instanceId;
        send({jsonrpc:"2.0",id:"p:ready",method:"host.ready",params:{instanceId,status:"ready"}});
      } else if(frame.method === "plugin.invoke") {
        invocation = frame;
        if(frame.params.input === "saturate") {
          for(let i=0;i<6;i++) send({jsonrpc:"2.0",id:"p:blocked-admit:"+i,method:"host.effect.admit",params:{
            instanceId,occurrenceId:frame.params.occurrenceId,remainingMs:60_000,
            effect:{kind:"desktop.submit",title:"test",body:"blocked"}}});
          return;
        }
        send({jsonrpc:"2.0",id:"p:admit",method:"host.effect.admit",params:{
          instanceId,occurrenceId:frame.params.occurrenceId,remainingMs:60_000,
          effect:{kind:"desktop.submit",title:"test",body:"executed"}}});
      } else if(frame.id === "p:admit") {
        send({jsonrpc:"2.0",id:"p:execute",method:"host.effect.execute",params:frame.result});
      } else if(frame.id === "p:execute") {
        send({jsonrpc:"2.0",id:invocation.id,result:{instanceId,
          invocationId:invocation.params.invocationId,status:"completed",output:frame.result.status}});
      } else if(frame.id?.startsWith("p:blocked-admit:")) {
        blocked.push(frame.result);
        if(blocked.length === 6) {
          blocked.forEach((params,i) => send({jsonrpc:"2.0",id:"p:blocked-execute:"+i,method:"host.effect.execute",params}));
          send({jsonrpc:"2.0",id:"p:blocked-cancel",method:"host.effect.cancel",params:{
            instanceId,occurrenceId:invocation.params.occurrenceId,actionId:blocked[0].actionId,reason:"user"}});
        }
      } else if(frame.id === "p:blocked-cancel") {
        send({jsonrpc:"2.0",id:invocation.id,result:{instanceId,
          invocationId:invocation.params.invocationId,status:"completed",output:frame.result.status}});
      } else if(frame.method === "plugin.shutdown") process.exit(0);
    });
  `;
  let host: ProcessPluginHost | undefined;
  try {
    host = await ProcessPluginHost.start({
      executable: node,
      argv: ["-e", code],
      cwd: root,
      env: {},
      stateRoot: root,
      instance: {
        runtimeId: "runtime",
        instanceId: "duplex",
        profileId: "profile",
        generation: "generation",
        configRevision: "config",
        stateNamespace: "state",
        package: pkg,
      },
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators }],
      ledger: new PluginHostReservationModel(),
      effects,
      captureOccurrence: (admitted, deadline) => ({
        instance: {
          runtimeId: admitted.runtimeId,
          instanceId: "duplex",
          profileId: admitted.profileId,
          generation: admitted.generation,
          configRevision: admitted.configRevision,
          stateNamespace: "state",
          package: pkg,
        },
        operationId: admitted.operationId,
        runId: admitted.runId,
        deadline,
        purpose: "invocation",
        admittedConfig: { revision: admitted.configRevision },
        registryLease: "lease-generation",
        permissionMode: "declared",
        requestedCapabilities: ["desktop.submit"],
        permissionCeiling: ["desktop.submit"],
      }),
    });
    await host.ready;
    expect(await host.invoke("callback", scope, handler, null)).toEqual({
      status: "completed",
      output: "completed",
    });
    expect(submitted).toEqual(["executed"]);
    expect(await host.invoke("saturated", scope, handler, "saturate")).toEqual({
      status: "completed",
      output: "accepted",
    });
    expect(waiting).toBe(6);
    expect(submitted).toEqual(["executed"]);
  } finally {
    const result = await host?.shutdown("failed");
    expect(result?.cleanup.status).toBe("complete");
    await rm(root, { recursive: true, force: true });
  }
});

it("process host advertises no routes without occurrence capture", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-capabilities-"));
  const code = `
    const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
    let instanceId, features;
    send({jsonrpc:"2.0",id:"p:handshake",method:"host.handshake",params:{
      protocols:[{major:1,minor:1}],applicationVersion:{major:0,minor:1,patch:0},
      package:${JSON.stringify(pkg)},requiredFeatures:["host.supervision.v1"],
      optionalFeatures:["host.effects.v1","host.observation.v1","host.contributions.v1"],
      limits:{frameBytes:65536,nesting:16,identifierBytes:256,collectionEntries:128}}});
    require("node:readline").createInterface({input:process.stdin}).on("line", line => {
      const frame = JSON.parse(line);
      if(frame.id === "p:handshake") {
        ({instance:{instanceId},features} = frame.result);
        send({jsonrpc:"2.0",id:"p:ready",method:"host.ready",params:{instanceId,status:"ready"}});
      } else if(frame.method === "plugin.invoke") {
        send({jsonrpc:"2.0",id:frame.id,result:{instanceId,
          invocationId:frame.params.invocationId,status:"completed",output:features}});
      } else if(frame.method === "plugin.shutdown") process.exit(0);
    });
  `;
  let host: ProcessPluginHost | undefined;
  try {
    host = await ProcessPluginHost.start({
      executable: node,
      argv: ["-e", code],
      cwd: root,
      env: {},
      stateRoot: root,
      instance: {
        runtimeId: "runtime",
        instanceId: "limited",
        profileId: "profile",
        generation: "generation",
        configRevision: "config",
        stateNamespace: "state",
        package: pkg,
      },
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators }],
      ledger: new PluginHostReservationModel(),
      effects: new PluginEffectLedger({ current: () => ({ epoch: 0, allowed: true }) }, {}),
    });
    await host.ready;
    expect(await host.invoke("capabilities", scope, handler, null)).toEqual({
      status: "completed",
      output: ["host.supervision.v1"],
    });
  } finally {
    expect((await host?.shutdown("failed"))?.cleanup.status).toBe("complete");
    await rm(root, { recursive: true, force: true });
  }
});
