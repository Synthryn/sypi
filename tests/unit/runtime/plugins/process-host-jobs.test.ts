import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { PluginHostScope } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { eventually } from "../../../helpers/eventually.ts";

const fixture = fileURLToPath(
  new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
);
const pkg = {
  origin: "fixture",
  id: "echo",
  version: { major: 0, minor: 1, patch: 0 },
  digest: "fixture-digest",
};
const handler = { id: "echo", inputContract: "json-v1", outputContract: "json-v1" };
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

it("a package's job reports reach the host between calls, a stop reaches the package, and the output is masked", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-job-notices-"));
  const reports: unknown[] = [];
  const host = await ProcessPluginHost.start({
    executable: realpathSync(process.execPath),
    argv: [fixture, "echo", JSON.stringify(pkg)],
    cwd: realpathSync(root),
    env: {},
    stateRoot: root,
    instance: {
      runtimeId: "runtime",
      instanceId: "instance-0",
      profileId: "profile",
      generation: "generation",
      configRevision: "config",
      stateNamespace: "state",
      package: pkg,
    },
    grants: { revision: "grants", actions: ["handler.invoke", "operation.cancel-own"] },
    readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
    handlers: [{ handler, validators: { input: () => true, output: () => true } }],
    ledger: new PluginHostReservationModel(),
    jobs: { update: (instanceId, jobId, update) => void reports.push([instanceId, jobId, update]) },
    scrub: (value) => JSON.parse(JSON.stringify(value).replaceAll("hunter2!", "[redacted]")),
  });
  try {
    await host.ready;
    expect(await host.invoke("call", scope, handler, "report")).toEqual({
      status: "completed",
      output: "report",
    });
    expect(await host.invoke("call-2", scope, handler, "password hunter2!")).toEqual({
      status: "completed",
      output: "password [redacted]",
    });
    host.notifyJobStop("t1");
    await eventually(() => expect(reports.length).toBe(2));
    expect(reports).toEqual([
      ["instance-0", "t1", { append: "output\n" }],
      ["instance-0", "t1", { status: "cancelled", append: "stopped\n" }],
    ]);
  } finally {
    await host.shutdown("failed");
    await host.completed;
    await rm(root, { recursive: true, force: true });
  }
}, 8000);
