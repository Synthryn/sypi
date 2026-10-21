import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { ProcessPluginHost } from "./process-host.ts";
import { PluginHostReservationModel } from "./host-state.ts";
import type { PluginHostScope } from "../../../protocol/src/plugin-host-contract.ts";

const node = realpathSync(process.execPath);
const fixture = fileURLToPath(
  new URL("../../../../tests/fixtures/protocol-peer/live-peer.mjs", import.meta.url),
);
const pythonFixture = fileURLToPath(
  new URL("../../../../tests/fixtures/protocol-peer/peer.py", import.meta.url),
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
) {
  const root = await mkdtemp(join(tmpdir(), "sypi-live-"));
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
            : [{ handler, validators }],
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
}, 5000);

it("malformed peer output fails closed and settles in-flight invocation as unknown", async () => {
  await peers(async (start) => {
    const host = await start("malformed");
    expect(await host.invoke("bad", scope, handler, "go")).toEqual({ status: "unknown" });
    expect((await host.completed).cleanup.status).toBe("complete");
  });
}, 5000);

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
}, 5000);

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
}, 5000);

it("python peer registers invokes and cancels through the same host", async () => {
  await peers(async (start) => {
    const host = await start("echo", true);
    expect(await host.invoke("python", scope, handler, { value: 12 })).toEqual({
      status: "completed",
      output: { value: 12 },
    });
    const cancelled = host.invoke("cancel", scope, handler, "wait");
    host.cancel("cancel", scope);
    expect(await cancelled).toEqual({ status: "cancelled" });
    expect((await host.shutdown()).cleanup.status).toBe("complete");
  });
}, 5000);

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
}, 5000);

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
}, 5000);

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
}, 5000);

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
}, 5000);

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
}, 5000);
