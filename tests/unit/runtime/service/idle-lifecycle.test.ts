import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createPrivateProviderFixture } from "../../../fixtures/private-provider.ts";

test("idle shutdown waits for attached clients and retained work, then stops after detach", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-idle-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const provider = createPrivateProviderFixture({ holdFirstResponse: true });
  const runtime = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    idleTimeoutMs: 25,
  });
  let connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  let idle = false;
  const idlePromise = runtime.waitForIdle().then(() => {
    idle = true;
    return null;
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const initial = await peer.openWorkspace();
    await peer.selectProfile(initial.runtime.profile.id);
    const selected = await peer.openWorkspace();
    const submitted = parseRpcEnvelope(
      await connection.sendFrame(
        encodeRpcRequest("client.session.submit", "idle-submit", {
          sequenceId: "idle-submission",
          selectionRevision: selected.runtime.selectionRevision ?? "",
          payload: { text: "Keep working" },
        }),
      ),
    );
    assert.equal(submitted.kind, "response");
    assert.equal("error" in submitted, false, JSON.stringify(submitted));
    await provider.firstRequestStarted;
    // Only the timers are faked: socket I/O stays real, and the idle timer is the thing under test.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await createExitPeer(connection).quit("continue");
    await connection.close();
    await vi.advanceTimersByTimeAsync(50);
    assert.equal(idle, false, "retained provider work must prevent idle shutdown");
    connection = await connectPrivateLocalService({
      socketPath: runtime.socketPath,
      credentialPath: runtime.credentialPaths.user,
    });
    provider.releaseFirstResponse();
    await createExitPeer(connection).quit("stop");
    await vi.advanceTimersByTimeAsync(50);
    assert.equal(idle, false, "attached client must prevent idle shutdown even after Stop");
    await connection.close();
    // The idle timer is armed only once the runtime notices the detach.
    await eventually(async () => {
      await vi.advanceTimersByTimeAsync(25);
      assert.equal(idle, true);
    });
    await idlePromise;
  } finally {
    vi.useRealTimers();
    provider.releaseFirstResponse();
    await connection.close();
    await runtime.waitForActiveDispatches();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);

test("only a window keeps the runtime from idling: a model connection alone does not", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-idle-window-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const runtime = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    idleTimeoutMs: 25,
  });
  const window = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const model = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.model,
  });
  let idle = false;
  const idlePromise = runtime.waitForIdle().then(() => {
    idle = true;
    return null;
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await vi.advanceTimersByTimeAsync(100);
    assert.equal(idle, false, "an open window keeps the runtime");
    await window.close();
    // The idle timer is armed only once the runtime notices the detach.
    await eventually(async () => {
      await vi.advanceTimersByTimeAsync(100);
      assert.equal(idle, true, "the model connection left open does not keep it");
    });
    await idlePromise;
  } finally {
    vi.useRealTimers();
    await window.close();
    await model.close();
    await runtime.waitForActiveDispatches();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);

test("the default idle deadline reclaims only after 30 seconds", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-idle-default-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const runtime = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let idle = false;
    const reclaimed = runtime.waitForIdle().then(() => {
      idle = true;
      return null;
    });
    await vi.advanceTimersByTimeAsync(29_999);
    assert.equal(idle, false, "the production default must not reclaim early");
    await vi.advanceTimersByTimeAsync(1);
    await reclaimed;
    assert.equal(idle, true, "the production default must reclaim at 30 seconds");
  } finally {
    vi.useRealTimers();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("retire refuses while another client is attached, then exits the runtime as soon as the last one detaches", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-retire-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "work");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const runtime = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connect = () =>
    connectPrivateLocalService({
      socketPath: runtime.socketPath,
      credentialPath: runtime.credentialPaths.user,
    });
  const first = await connect();
  const second = await connect();
  let idle = false;
  const idlePromise = runtime.waitForIdle().then(() => {
    idle = true;
    return null;
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const busy = await createExitPeer(first).retire();
    assert.equal(busy.status, "busy");
    await second.close();
    // Retire stays busy until the runtime notices the second client's detach.
    await eventually(async () =>
      assert.deepEqual(await createExitPeer(first).retire(), { status: "retiring" }),
    );
    await vi.advanceTimersByTimeAsync(20);
    assert.equal(idle, false, "an attached client keeps the runtime until it detaches");
    await first.close();
    // The production idle deadline is 30 seconds; retire must not wait for it.
    // No fake time passes here, so only an immediate exit gets through.
    await eventually(async () => {
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(idle, true);
    });
    await idlePromise;
  } finally {
    vi.useRealTimers();
    await first.close();
    await second.close();
    await runtime.waitForActiveDispatches();
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);
