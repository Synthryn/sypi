import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";

import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { REMOVE, type ProfileDefinition } from "../../packages/runtime/src/profiles/resolve.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";
import { createClientWorkspace } from "../../apps/tui/src/app/client-app.tsx";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";

async function waitFor(
  workspace: ReturnType<typeof createClientWorkspace>,
  renderer: ReturnType<typeof testRender>,
  ready: () => boolean,
  description: string,
): Promise<void> {
  if (ready()) return;
  await new Promise<void>((resolve, reject) => {
    let checking = false;
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      if (error) reject(error);
      else resolve();
    };
    const check = (): void => {
      if (settled || checking) return;
      checking = true;
      void renderer.user.idle().then(
        (idle) => {
          checking = false;
          if (!idle.ok) {
            finish(new Error(`native renderer idle failed: ${idle.error.received.join(", ")}`));
          } else if (ready()) {
            finish();
          }
          return null;
        },
        (cause: unknown) => {
          checking = false;
          finish(cause instanceof Error ? cause : new Error(String(cause)));
        },
      );
    };
    const timeout = setTimeout(
      () => finish(new Error(`${description} did not occur\n${renderer.screen.captureText()}`)),
      5_000,
    );
    unsubscribe = workspace.source.subscribe(check);
    check();
  });
}

function assertButtonReachable(
  renderer: ReturnType<typeof testRender>,
  name: string,
  columns: number,
  rows: number,
): void {
  const bounds = renderer.screen.getByRole("button", { name }).node?.bounds;
  assert.ok(bounds, `${name} has no native accessible bounds at ${columns}x${rows}`);
  assert.ok(
    bounds.column >= 0 &&
      bounds.row >= 0 &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.column + bounds.width <= columns &&
      bounds.row + bounds.height <= rows,
    `${name} is outside the visible ${columns}x${rows} viewport`,
  );
}

test("next message destination stays bound to its profile and preserves controls", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-private-destination-native-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const provider = createPrivateProviderFixture();
  const configuredSourceProfileId = "profile-configured-source";
  const profileId = "profile-ready";
  const unavailableProfileId = "profile-unavailable";
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  const configuredSourceProfile: ProfileDefinition = {
    id: configuredSourceProfileId,
    displayName: "Configured source",
    revision: "configured-source-1",
    sections: {
      authReferences: {
        local: {
          credentialReference: provider.credentialReference,
          modelReference: provider.modelReference,
        },
      },
      appearance: { local: { theme: "light" } },
    },
  };
  const readyProfile: ProfileDefinition = {
    id: profileId,
    displayName: "Ready",
    revision: "ready-1",
    sections: {
      authReferences: {
        source: {
          kind: "follow",
          profileId: configuredSourceProfileId,
          section: "authReferences",
        },
      },
      appearance: { local: { theme: "light" } },
    },
  };
  const unavailableProfile: ProfileDefinition = {
    id: unavailableProfileId,
    displayName: "Unavailable",
    revision: "unavailable-1",
    sections: {
      authReferences: {
        local: { credentialReference: REMOVE, modelReference: REMOVE },
      },
      appearance: { local: { theme: "light" } },
    },
  };
  assert.deepEqual(store.create(configuredSourceProfile, []), []);
  assert.deepEqual(store.create(readyProfile, []), []);
  assert.deepEqual(store.create(unavailableProfile, []), []);

  let runtime: PrivateRuntimeApplication | undefined;
  let runtimeClosed = false;
  let activeWorkspace: ReturnType<typeof createClientWorkspace> | undefined;
  let rendererForCleanup: ReturnType<typeof testRender> | undefined;
  let connection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let unsubscribeDisconnect: (() => void) | undefined;
  try {
    runtime = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const clientConnection = await connectPrivateLocalService({
      socketPath: runtime.socketPath,
      credentialPath: runtime.credentialPaths.user,
    });
    connection = clientConnection;
    const profilePeer = createRemoteProfilePeer(clientConnection);
    const initial = await profilePeer.selectProfile(profileId);
    const workspace = createClientWorkspace({
      initialSnapshot: initial.runtime,
      initialSnapshotFrame: initial.snapshotFrame,
      profilePeer,
      requestResync: (reason) => {
        throw new Error(`unexpected runtime resync: ${reason}`);
      },
      sendFrame: async () => undefined,
      providerLabel: initial.providerLabel,
      ...(initial.nextDestination === undefined
        ? {}
        : { nextDestination: initial.nextDestination }),
      nextDestinationForProfile: (selectedProfileId) =>
        profilePeer.getNextDestination(selectedProfileId),
      ...(initial.activeStop === undefined ? {} : { initialStopTarget: initial.activeStop }),
    });
    activeWorkspace = workspace;
    unsubscribeDisconnect = clientConnection.onDisconnect?.(() => workspace.disconnect());
    const renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 20 },
      actions: workspace.actions,
    });
    rendererForCleanup = renderer;

    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.frame.columns, 40);
    assert.equal(renderer.frame.rows, 20);
    assert.equal(workspace.session.snapshot?.profile.id, profileId);
    assert.equal(provider.requests(), 0);
    for (const name of ["Session", "Profiles", "Approvals", "Stop"])
      assertButtonReachable(renderer, name, 40, 20);

    assert.equal((await renderer.user.resize({ columns: 100, rows: 32 })).ok, true);
    assert.match(renderer.screen.captureText(), /Next: Responses · private-fixture-model/u);
    for (const name of ["Session", "Profiles", "Approvals", "Stop"])
      assertButtonReachable(renderer, name, 100, 32);

    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await waitFor(
      workspace,
      renderer,
      () =>
        renderer.screen.captureText().includes("Profile: Ready") &&
        profilePeer.getAuthReferencesSourceKind(profileId) === "follow" &&
        profilePeer.getAuthReferencesFollowSourceId(profileId) === configuredSourceProfileId,
      "loaded configured profile source",
    );
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Show authentication controls" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    await waitFor(
      workspace,
      renderer,
      () => {
        const source = renderer.screen.queryByRole("textbox", {
          name: "Auth reference follow source ID",
        });
        const follow = renderer.screen.queryByRole("button", { name: "Follow auth references" });
        return source?.node?.state.disabled === false && follow?.node?.state.disabled === false;
      },
      "loaded auth-reference draft controls",
    );
    const authSource = renderer.screen.getByRole("textbox", {
      name: "Auth reference follow source ID",
    });
    assert.ok(authSource.nodeId, "auth source textbox needs a native identity");
    const sourceClick = await renderer.user.clickTarget(authSource);
    const inputState = () => {
      const source = renderer.screen.queryByRole("textbox", {
        name: "Auth reference follow source ID",
      });
      return source
        ? {
            nodeId: source.nodeId,
            disabled: source.node?.state.disabled,
            bounds: source.node?.bounds,
          }
        : null;
    };
    if (!sourceClick.ok || renderer.screen.queryFocused() !== authSource.nodeId) {
      throw new Error(
        `auth source focus failed: ${JSON.stringify({
          click: sourceClick.ok
            ? {
                route: sourceClick.value.route,
                commandId: sourceClick.value.command?.commandId,
                pointerActivated: sourceClick.value.pointer?.activated,
              }
            : { errorCode: sourceClick.error.code, message: sourceClick.error.cause?.message },
          focused: renderer.screen.queryFocused(),
          textbox: inputState(),
        })}`,
      );
    }
    const filledAuthSource = await renderer.user.fill(unavailableProfileId);
    if (!filledAuthSource.ok) {
      throw new Error(
        `auth source fill failed: ${JSON.stringify({
          errorCode: filledAuthSource.error.code,
          message: filledAuthSource.error.cause?.message,
          focused: renderer.screen.queryFocused(),
          textbox: inputState(),
          click: {
            route: sourceClick.value.route,
            commandId: sourceClick.value.command?.commandId,
            pointerActivated: sourceClick.value.pointer?.activated,
          },
        })}`,
      );
    }
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes(unavailableProfileId));
    const followAuth = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Follow auth references" }),
    );
    if (!followAuth.ok)
      throw new Error(`${followAuth.error.code}: ${followAuth.error.cause?.message ?? "failed"}`);
    assert.equal(followAuth.value.command?.commandId, "profile.authReferences.follow");
    assert.equal(followAuth.value.pointer?.activated, true);
    await waitFor(
      workspace,
      renderer,
      () =>
        profilePeer.getAuthReferencesFollowSourceId(profileId) === unavailableProfileId &&
        renderer.screen.captureText().includes("Next: unavailable"),
      "unbound source draft destination",
    );
    assert.equal(workspace.session.snapshot?.profile.id, profileId);
    assert.equal(provider.requests(), 0);

    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Discard" })))
        .ok,
      true,
    );
    await waitFor(
      workspace,
      renderer,
      () =>
        profilePeer.getAuthReferencesFollowSourceId(profileId) === configuredSourceProfileId &&
        renderer.screen.captureText().includes("Next: Responses · private-fixture-model"),
      "configured destination after draft discard",
    );

    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Session" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Approvals" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assertButtonReachable(renderer, "Stop", 100, 32);
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Session" })))
        .ok,
      true,
    );
    await renderer.user.idle();

    const configuredSnapshot = await profilePeer.openWorkspace();
    assert.equal(configuredSnapshot.runtime.profile.id, profileId);
    assert.equal(provider.requests(), 0);
    const otherProfile = await profilePeer.selectProfile(unavailableProfileId);
    assert.equal(otherProfile.runtime.profile.id, unavailableProfileId);
    assert.equal(otherProfile.nextDestination?.status, "unavailable");

    workspace.updateSnapshot(
      otherProfile.runtime,
      otherProfile.snapshotFrame,
      otherProfile.pendingApproval,
      otherProfile.activeStop,
      configuredSnapshot.nextDestination,
    );
    await waitFor(
      workspace,
      renderer,
      () => renderer.screen.captureText().includes("Next: unknown"),
      "stale profile destination rejection",
    );
    assert.equal(workspace.session.snapshot?.profile.id, unavailableProfileId);
    assert.doesNotMatch(renderer.screen.captureText(), /private-fixture-model/u);

    await runtime.waitForActiveDispatches();
    await runtime.close();
    runtimeClosed = true;
    await waitFor(
      workspace,
      renderer,
      () => workspace.session.snapshot?.connection === "disconnected",
      "runtime disconnect",
    );
    assert.match(renderer.screen.captureText(), /Next: unknown/u);
    assert.doesNotMatch(renderer.screen.captureText(), /private-fixture-model/u);
    assert.equal(provider.requests(), 0);
  } finally {
    rendererForCleanup?.dispose();
    activeWorkspace?.source.dispose();
    unsubscribeDisconnect?.();
    await connection?.close().catch(() => undefined);
    if (runtime && !runtimeClosed) {
      await runtime.waitForActiveDispatches();
      await runtime.close();
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});
