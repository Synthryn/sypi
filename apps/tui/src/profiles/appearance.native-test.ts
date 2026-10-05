import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { AppSource } from "sytui";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { FULL_PALETTE, LIGHT_PALETTE } from "../presentation/full.tsx";
import { selectPresentation } from "../presentation/select.ts";
import { createClientWorkspace } from "../app/client-app.tsx";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createNonOwningRenderSource<State>(source: AppSource<State>): AppSource<State> {
  return {
    getSnapshot: () => source.getSnapshot(),
    subscribe: (listener) => source.subscribe(listener),
    render: (snapshot, context) => source.render(snapshot, context),
    ...(source.invalidate === undefined
      ? {}
      : { invalidate: (change) => source.invalidate?.(change) }),
    ...(source.whenIdle === undefined
      ? {}
      : { whenIdle: () => source.whenIdle?.() ?? Promise.resolve() }),
    dispose() {},
  };
}

function createHeldProfileConnection(connection: PrivateLocalConnection) {
  let nextProfileId: string | undefined;
  let notifyHeld: (() => void) | undefined;
  let releaseHeld: (() => void) | undefined;
  let heldReady: Promise<void> | undefined;

  const controlled: PrivateLocalConnection = {
    sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      const profileId =
        request.kind === "request" &&
        request.method === "client.profile.open" &&
        isRecord(request.params) &&
        typeof request.params["profileId"] === "string"
          ? request.params["profileId"]
          : undefined;
      if (nextProfileId === undefined || profileId !== nextProfileId)
        return connection.sendFrame(frame);

      nextProfileId = undefined;
      return connection.sendFrame(frame).then(
        (response) =>
          new Promise<Uint8Array>((resolve) => {
            releaseHeld = () => resolve(response);
            notifyHeld?.();
            notifyHeld = undefined;
          }),
      );
    },
    onFrame: (listener) => connection.onFrame(listener),
    onDisconnect: (listener) => connection.onDisconnect?.(listener) ?? (() => {}),
    close: () => connection.close(),
  };

  return {
    connection: controlled,
    holdNextOpen(profileId: string): void {
      nextProfileId = profileId;
      heldReady = new Promise<void>((resolve) => {
        notifyHeld = resolve;
      });
      releaseHeld = undefined;
    },
    async waitForHeldOpen(): Promise<void> {
      if (!heldReady) throw new Error("no profile open was scheduled for holding");
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          heldReady,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error("profile open was not held")), 5_000);
          }),
        ]);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }
    },
    releaseOpen(): void {
      if (!releaseHeld) throw new Error("profile open response is not waiting");
      const release = releaseHeld;
      releaseHeld = undefined;
      release();
    },
  };
}

function createProfileLoadReadiness(peer: RemoteProfilePeer) {
  let loadedProfileDrafts = new Set<string>();
  let failedProfileDraftLoads = new Map<string, unknown>();
  let profileDraftWaiters = new Map<
    string,
    Array<{ readonly resolve: () => void; readonly reject: (cause: unknown) => void }>
  >();

  function waitForProfileDraft(profileId: string): Promise<void> {
    if (loadedProfileDrafts.has(profileId)) return Promise.resolve();
    if (failedProfileDraftLoads.has(profileId))
      return Promise.reject(failedProfileDraftLoads.get(profileId));
    return new Promise<void>((resolve, reject) => {
      const waiters = profileDraftWaiters.get(profileId) ?? [];
      waiters.push({ resolve, reject });
      profileDraftWaiters.set(profileId, waiters);
    });
  }

  function markProfileDraftLoaded(profileId: string): void {
    loadedProfileDrafts.add(profileId);
    failedProfileDraftLoads.delete(profileId);
    for (const waiter of profileDraftWaiters.get(profileId) ?? []) waiter.resolve();
    profileDraftWaiters.delete(profileId);
  }

  function markProfileDraftFailed(profileId: string, cause: unknown): void {
    failedProfileDraftLoads.set(profileId, cause);
    for (const waiter of profileDraftWaiters.get(profileId) ?? []) waiter.reject(cause);
    profileDraftWaiters.delete(profileId);
  }

  const editorPeer: RemoteProfilePeer = {
    ...peer,
    async loadDraft(profileId) {
      try {
        const loaded = await peer.loadDraft(profileId);
        markProfileDraftLoaded(profileId);
        return loaded;
      } catch (cause) {
        markProfileDraftFailed(profileId, cause);
        throw cause;
      }
    },
  };

  return {
    editorPeer,
    waitForProfileDraft,
    expectNextProfileDraft(profileId: string): Promise<void> {
      loadedProfileDrafts.delete(profileId);
      failedProfileDraftLoads.delete(profileId);
      return waitForProfileDraft(profileId);
    },
  };
}

function assertProfilePalette(
  renderer: ReturnType<typeof testRender>,
  theme: "light" | "dark",
  selectedNavigation = "Profiles",
): void {
  const palette = theme === "light" ? LIGHT_PALETTE : FULL_PALETTE;
  const selectedButton = renderer.screen.getByRole("button", { name: selectedNavigation });
  const selectedBounds = selectedButton.node?.bounds;
  assert.ok(selectedBounds, `the selected ${selectedNavigation} navigation control is visible`);
  const styles = renderer.frame.spans.flatMap((span) => {
    if (
      span.row < selectedBounds.row ||
      span.row >= selectedBounds.row + selectedBounds.height ||
      span.startColumn >= selectedBounds.column + selectedBounds.width ||
      span.startColumn + span.width <= selectedBounds.column
    )
      return [];
    const style = renderer.frame.styles.find(({ id }) => id === span.styleId);
    assert.ok(style);
    return [style];
  });
  assert.ok(
    styles.some(
      ({ background, foreground }) =>
        background === palette.indigo && foreground === palette.selectionForeground,
    ),
    `the selected ${selectedNavigation} control does not use the ${theme} profile palette`,
  );
}

void test(
  "profile appearance preview stays isolated and survives save reopen",
  { timeout: 15_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-appearance-"));
    const diagnosticStartedAt = process.hrtime.bigint();
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });

    let application: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let peer: RemoteProfilePeer | undefined;
    let profileReadiness: ReturnType<typeof createProfileLoadReadiness> | undefined;
    let initialProfileId: string | undefined;
    let workspace: ReturnType<typeof createClientWorkspace> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    let step = "initializing";

    function recordCheckpoint(name: string): void {
      const elapsedMs = Number(process.hrtime.bigint() - diagnosticStartedAt) / 1_000_000;
      context.diagnostic(JSON.stringify({ step: name, elapsedMs }));
    }

    async function start(presentation: "full" | "minimal", holdProfileOpen = false) {
      application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
      const rawConnection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const held = holdProfileOpen ? createHeldProfileConnection(rawConnection) : undefined;
      connection = held?.connection ?? rawConnection;
      const activeConnection = connection;
      const activePeer = createRemoteProfilePeer(activeConnection);
      peer = activePeer;
      const initial = await activePeer.openWorkspace();
      initialProfileId = initial.runtime.profile.id;
      profileReadiness = createProfileLoadReadiness(activePeer);
      const activeWorkspace = createClientWorkspace({
        initialSnapshotFrame: initial.snapshotFrame,
        initialSnapshot: initial.runtime,
        profilePeer: profileReadiness.editorPeer,
        requestResync: (reason) => {
          throw new Error(`unexpected runtime resynchronization: ${reason}`);
        },
        sendFrame: async (frame) => {
          const response = parseRpcEnvelope(await activeConnection.sendFrame(frame));
          if (response.kind !== "response") throw new Error("runtime omitted submission response");
          if ("error" in response) throw new Error(response.error.message);
          const result = response.result;
          if (
            isRecord(result) &&
            result["status"] === "reconciliation-required" &&
            typeof result["sequenceId"] === "string"
          ) {
            return { status: "reconciliation-required", sequenceId: result["sequenceId"] };
          }
          if (isRecord(result) && result["status"] === "admitted") return;
          throw new Error("runtime did not admit the submission");
        },
        presentationMode: presentation,
        presentation: selectPresentation(presentation),
      });
      workspace = activeWorkspace;
      renderer = testRender(createNonOwningRenderSource(activeWorkspace.source), {
        viewport: { columns: 100, rows: 32 },
        actions: workspace.actions,
      });
      return held;
    }

    async function clickButton(name: string, commandId: string): Promise<void> {
      if (!renderer || !workspace) throw new Error("native workspace is unavailable");
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.ok(result.ok, `${name} could not be activated: ${renderer.screen.captureText()}`);
      assert.equal(result.value.command?.commandId, commandId);
      assert.equal(result.value.pointer?.activated, true);
      assert.ok((await renderer.user.idle()).ok);
    }

    async function fillTextbox(name: string, value: string): Promise<void> {
      if (!renderer || !workspace) throw new Error("native workspace is unavailable");
      const input = await renderer.screen.waitFor(() => {
        const candidate = renderer?.screen.queryByRole("textbox", { name });
        return candidate?.node?.state.disabled === false ? candidate : null;
      });
      assert.ok(input, `${name} is unavailable: ${renderer.screen.captureText()}`);
      assert.ok((await renderer.user.clickTarget(input)).ok);
      assert.ok((await renderer.user.fill(value)).ok);
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(renderer.screen.getByRole("textbox", { name }).node?.value, value);
    }

    async function showProfiles(theme: "light" | "dark"): Promise<void> {
      if (!renderer || !profileReadiness || !initialProfileId)
        throw new Error("native workspace profile readiness is unavailable");
      await clickButton("Profiles", "workspace.profiles");
      await profileReadiness.waitForProfileDraft(initialProfileId);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(new RegExp(`Appearance: ${theme}`, "u"));
      assertProfilePalette(renderer, theme);
    }

    async function toggleTheme(theme: "light" | "dark"): Promise<void> {
      if (!renderer) throw new Error("native workspace is unavailable");
      const action = await renderer.user.clickTarget(
        renderer.screen.getByRole("switch", { name: "Dark appearance" }),
      );
      assert.ok(action.ok, `appearance switch failed: ${renderer.screen.captureText()}`);
      assert.equal(action.value.command?.commandId, "profile.theme.toggle");
      assert.ok(action.value.pointer?.activated);
      await renderer.user.idle();
      await renderer.screen.waitForText(new RegExp(`Appearance: ${theme}`, "u"));
      assertProfilePalette(renderer, theme);
    }

    async function selectProfile(profileId: string, name: string, theme: "light" | "dark") {
      if (!renderer || !workspace || !peer || !profileReadiness)
        throw new Error("native workspace profile readiness is unavailable");
      await clickButton("Saved profiles", "profile.select.open");
      const option = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("option", { name }) ?? null,
      );
      assert.ok(option, `${name} is missing from the profile selector`);
      const alreadySelected = renderer.screen.captureText().includes(`ID: ${profileId}`);
      const profileLoad = alreadySelected
        ? undefined
        : profileReadiness.expectNextProfileDraft(profileId);
      const selected = await renderer.user.clickTarget(option);
      assert.ok(selected.ok, `${name} could not be selected: ${renderer.screen.captureText()}`);
      assert.equal(selected.value.command?.commandId, peer.profileCommandId(profileId));
      assert.ok(selected.value.pointer?.activated);
      await profileLoad;
      await renderer.user.idle();
      await renderer.screen.waitForText(new RegExp(`Profile: ${name}`, "u"));
      await renderer.screen.waitForText(new RegExp(`Appearance: ${theme}`, "u"));
      assertProfilePalette(renderer, theme);
    }

    async function createProfile(name: string): Promise<string> {
      if (!renderer || !peer || !profileReadiness)
        throw new Error("native workspace profile readiness is unavailable");
      await fillTextbox("New profile name", name);
      await clickButton("Create profile", "profile.create");
      await renderer.screen.waitForText(new RegExp(`Profile: ${name}`, "u"));
      const profile = peer.listProfiles().find(({ label }) => label === name);
      assert.ok(profile, `${name} was not published to the profile list`);
      await profileReadiness.waitForProfileDraft(profile.id);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: light/u);
      return profile.id;
    }

    async function stop(): Promise<void> {
      if (renderer) {
        assert.equal(renderer.dispose().ok, true);
        renderer = undefined;
      }
      workspace?.source.dispose();
      workspace = undefined;
      await connection?.close();
      connection = undefined;
      if (application) {
        await application.waitForActiveDispatches();
        await application.close();
        application = undefined;
      }
    }

    try {
      step = "open Full with the existing Default profile";
      const held = await start("full", true);
      assert.ok(peer);
      assert.ok(renderer);
      const defaultProfile = peer.listProfiles().find(({ label }) => label === "Default");
      assert.ok(defaultProfile);
      await showProfiles("light");

      step = "save a light appearance source and follow it from Night";
      const sourceId = await createProfile("Night source");
      await peer.setAppearanceTheme(sourceId, "light");
      const sourceSave = await peer.saveDraft(sourceId);
      assert.equal(sourceSave.status, "saved");
      const nightId = await createProfile("Night");
      const follow = await peer.setAppearanceFollowSource(nightId, sourceId);
      assert.equal(follow.status, "updated");
      const followSave = await peer.saveDraft(nightId);
      assert.equal(followSave.status, "saved");
      await peer.loadDraft(nightId);
      assert.equal(peer.getAppearanceSourceKind(nightId), "follow");
      assert.equal(peer.getAppearanceFollowSourceId(nightId), sourceId);

      step = "preview Night's inherited light appearance as an unsaved dark override";
      await toggleTheme("dark");
      assert.equal(peer.hasUnsavedChanges(nightId), true);
      assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "dark");
      assert.equal(peer.resolveDraft(sourceId).sections.appearance.values["theme"], "light");

      step = "switch to Default without painting Night's draft";
      await selectProfile(defaultProfile.id, "Default", "light");
      assert.equal(
        peer.resolveDraft(defaultProfile.id).sections.appearance.values["theme"],
        "light",
      );
      assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "dark");

      step = "create Day and hold Night's late profile projection";
      const dayId = await createProfile("Day");
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "light");
      if (!held || !profileReadiness || !workspace)
        throw new Error("held profile readiness is unavailable");
      held.holdNextOpen(nightId);
      await clickButton("Saved profiles", "profile.select.open");
      const nightOption = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("option", { name: "Night" }) ?? null,
      );
      assert.ok(nightOption);
      const nightDraftLoad = profileReadiness.expectNextProfileDraft(nightId);
      const selectNight = renderer.user.clickTarget(nightOption);
      await held.waitForHeldOpen();
      let nightOpenIsHeld = true;
      try {
        assert.equal(workspace.session.snapshot?.profile.id, nightId);
        step = "select Day through its workspace command while Night's native action is pending";
        assert.equal(
          renderer.screen.getByRole("button", { name: "Saved profiles" }).node?.state.disabled,
          false,
        );
        const dayCommandId = peer.profileCommandId(dayId);
        const selectDay = workspace.actions[dayCommandId];
        assert.ok(selectDay, `workspace command ${dayCommandId} is unavailable`);
        const dayDraftLoad = profileReadiness.expectNextProfileDraft(dayId);
        // Native input dispatch is serialized behind the outstanding Night click receipt.
        const daySelection = selectDay();
        await dayDraftLoad;
        assert.equal(workspace.session.snapshot?.profile.id, dayId);
        held.releaseOpen();
        nightOpenIsHeld = false;
        const [nightSelection] = await Promise.all([selectNight, daySelection, nightDraftLoad]);
        assert.ok(nightSelection.ok);
        assert.equal(nightSelection.value.command?.commandId, peer.profileCommandId(nightId));
        await renderer.user.idle();
        assert.match(renderer.screen.captureText(), /Profile: Day/u);
        assert.match(renderer.screen.captureText(), /Appearance: light/u);
        assertProfilePalette(renderer, "light");
      } finally {
        if (nightOpenIsHeld) held.releaseOpen();
      }
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Profile: Day/u);
      await renderer.screen.waitForText(/Appearance: light/u);
      assertProfilePalette(renderer, "light");

      step = "discard Night's draft back to its saved light appearance";
      await selectProfile(nightId, "Night", "dark");
      const nightDiscardLoad = profileReadiness.expectNextProfileDraft(nightId);
      await clickButton("Discard", "profile.discard");
      await nightDiscardLoad;
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: light/u);
      assertProfilePalette(renderer, "light");
      assert.equal(peer.hasUnsavedChanges(nightId), false);
      assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "light");
      assert.equal(peer.getAppearanceSourceKind(nightId), "follow");
      assert.equal(peer.getAppearanceFollowSourceId(nightId), sourceId);
      assert.equal(
        peer.resolveDraft(nightId).sections.appearance.provenance["/theme"]?.profileId,
        sourceId,
      );
      assert.ok(renderer.screen.captureText().includes(sourceId));

      step = "save Day's dark appearance and close the owning runtime";
      await selectProfile(dayId, "Day", "light");
      await toggleTheme("dark");
      const daySaveLoad = profileReadiness.expectNextProfileDraft(dayId);
      await clickButton("Save", "profile.save");
      await daySaveLoad;
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/\bSaved\b/u);
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "dark");
      assert.equal(peer.hasUnsavedChanges(dayId), false);
      await stop();

      step = "reopen the real runtime and restore Day's saved appearance in Minimal";
      await start("minimal");
      assert.ok(peer);
      assert.ok(renderer);
      if (!profileReadiness || !initialProfileId)
        throw new Error("reopened profile readiness is unavailable");
      await clickButton("Profiles", "workspace.profiles");
      await profileReadiness.waitForProfileDraft(initialProfileId);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: (light|dark)/u);
      const initialTheme = /Appearance: (light|dark)/u.exec(renderer.screen.captureText())?.[1];
      assert.ok(initialTheme === "light" || initialTheme === "dark");
      assertProfilePalette(renderer, initialTheme);
      await selectProfile(dayId, "Day", "dark");
      assert.equal((await renderer.user.resize({ columns: 40, rows: 24 })).ok, true);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: dark/u);
      assertProfilePalette(renderer, "dark");

      step = "preview light and discard back to persisted dark appearance";
      await toggleTheme("light");
      recordCheckpoint("before-close");
      await clickButton("Close editor", "profile.close.request");
      await renderer.screen.waitForText(/Save changes before closing\?/u);
      const savedDayReload = profileReadiness.expectNextProfileDraft(dayId);
      recordCheckpoint("before-discard-changes");
      await clickButton("Discard changes", "profile.close.discard");
      await savedDayReload;
      recordCheckpoint("after-discard-profile-load");
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(
        renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }),
        null,
      );
      const sessionInput = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("textbox", { name: "Message input" }) ?? null,
      );
      assert.ok(sessionInput);
      assertProfilePalette(renderer, "dark", "Session");
      recordCheckpoint("after-session-readback");
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "dark");
      assert.equal(peer.hasUnsavedChanges(dayId), false);
    } catch (cause) {
      context.diagnostic(
        JSON.stringify(
          {
            step,
            failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
            viewport: renderer
              ? { columns: renderer.frame.columns, rows: renderer.frame.rows }
              : null,
            frame: renderer?.screen.captureText() ?? null,
          },
          null,
          2,
        ),
      );
      throw cause;
    } finally {
      try {
        await stop();
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  },
);
