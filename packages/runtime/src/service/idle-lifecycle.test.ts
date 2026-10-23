import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { startPrivateRuntimeApplication } from "./application.ts";
import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import { createExitPeer } from "../../../client/src/exit-peer.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";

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
    await createExitPeer(connection).quit("continue");
    await connection.close();
    // Exercise the platform idle timer across live sockets; fake time would also alter transport timers.
    await delay(50);
    assert.equal(idle, false, "retained provider work must prevent idle shutdown");
    connection = await connectPrivateLocalService({
      socketPath: runtime.socketPath,
      credentialPath: runtime.credentialPaths.user,
    });
    provider.releaseFirstResponse();
    await createExitPeer(connection).quit("stop");
    await delay(50);
    assert.equal(idle, false, "attached client must prevent idle shutdown even after Stop");
    await connection.close();
    await idlePromise;
    assert.equal(idle, true);
  } finally {
    provider.releaseFirstResponse();
    await connection.close();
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
