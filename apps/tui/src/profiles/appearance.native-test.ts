import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithTransfer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { FULL_PALETTE, LIGHT_PALETTE } from "../presentation/full.tsx";
import {
  selectPresentation,
  prepareFullPresentation,
  prepareMinimalPresentation,
} from "../presentation/select.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { createProfileEditor } from "./editor.tsx";
import {
  baseCommandId,
  dispatchRefused,
  mountedAction,
  liveCommandId,
  mountNode,
  type MountedNode,
} from "../../../../tests/helpers/action-spy.ts";
await prepareFullPresentation();
await prepareReactSurfaces();

await prepareMinimalPresentation();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createHeldProfileConnection(connection: PrivateLocalConnection) {
  let nextProfileId: string | undefined;
  let notifyHeld: (() => void) | undefined;
  let releaseHeld: (() => void) | undefined;
  let heldReady: Promise<void> | undefined;
  let cancelled = false;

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
      return connection.sendFrame(frame).then((response) =>
        cancelled
          ? response
          : new Promise<Uint8Array>((resolve) => {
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
      cancelled = false;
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
    cancelPendingOpen(): void {
      cancelled = true;
      nextProfileId = undefined;
      const release = releaseHeld;
      releaseHeld = undefined;
      release?.();
    },
  };
}

function createProfileLoadReadiness(peer: RemoteProfilePeerWithTransfer) {
  const cancellations = new Set<unknown>();
  const observations: Array<Promise<{ cause?: unknown }>> = [];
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
    const waiting = new Promise<void>((resolve, reject) => {
      const waiters = profileDraftWaiters.get(profileId) ?? [];
      const cleanup = (): void => {
        clearTimeout(timer);
        const remaining = (profileDraftWaiters.get(profileId) ?? []).filter(
          (entry) => entry !== waiter,
        );
        if (remaining.length) profileDraftWaiters.set(profileId, remaining);
        else profileDraftWaiters.delete(profileId);
      };
      const waiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (cause: unknown) => {
          cleanup();
          reject(cause);
        },
      };
      const timer = setTimeout(
        () => waiter.reject(new Error(`Profile draft completion missing: ${profileId}`)),
        5000,
      );
      waiters.push(waiter);
      profileDraftWaiters.set(profileId, waiters);
    });
    observations.push(
      waiting.then(
        () => ({}),
        (cause: unknown) => ({ cause }),
      ),
    );
    return waiting;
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

  const editorPeer: RemoteProfilePeerWithTransfer = {
    ...peer,
    async openProfileEditor(profileId, expectedGuard) {
      try {
        const loaded = await peer.openProfileEditor(profileId, expectedGuard);
        if ("result" in loaded) {
          assert.equal(loaded.result.status, "opened");
          assert.ok(loaded.result.editorState?.guard);
        } else assert.equal(loaded.status, "stale");
        markProfileDraftLoaded(profileId);
        return loaded;
      } catch (cause) {
        markProfileDraftFailed(profileId, cause);
        throw cause;
      }
    },
  };

  function cancel(profileId: string, cause: unknown): void {
    cancellations.add(cause);
    const waiters = Array.from(profileDraftWaiters.get(profileId) ?? []);
    for (const waiter of waiters) waiter.reject(cause);
  }

  function expectNextProfileDraft(profileId: string): Promise<void> {
    loadedProfileDrafts.delete(profileId);
    failedProfileDraftLoads.delete(profileId);
    return waitForProfileDraft(profileId);
  }

  return {
    editorPeer,
    waitForProfileDraft,
    expectNextProfileDraft,
    async activate<T>(profileId: string, action: () => Promise<T>): Promise<T> {
      const waiting = expectNextProfileDraft(profileId);
      try {
        const result = await action();
        await waiting;
        return result;
      } catch (cause) {
        cancel(profileId, cause);
        const [settled] = await Promise.allSettled([waiting]);
        if (settled?.status === "rejected" && settled.reason !== cause) {
          const failure = new AggregateError(
            [cause, settled.reason],
            "Profile activation and draft load failed",
            { cause },
          );
          throw failure;
        }
        throw cause;
      }
    },
    async dispose(): Promise<void> {
      const cancellation = new Error("Profile readiness disposed before activation completed");
      const profiles = Array.from(profileDraftWaiters.keys());
      for (const profileId of profiles) cancel(profileId, cancellation);
      const results = await Promise.all(observations);
      const failures = results.filter(
        (result) => "cause" in result && !cancellations.has(result.cause),
      );
      if (failures.length)
        throw new AggregateError(
          failures.map((result) => result.cause),
          "Profile draft readiness failed",
        );
    },
  };
}

function assertProfilePalette(
  renderer: ReturnType<typeof testRender>,
  theme: "light" | "dark",
  selectedNavigation: string | null = "Profiles",
): void {
  const palette = theme === "light" ? LIGHT_PALETTE : FULL_PALETTE;
  if (selectedNavigation !== null) {
    // Settings replaces the workspace top bar: its header says where the user is and Close editor
    // is the way back.
    assert.match(renderer.screen.captureText(), /SyPi\s+\/\s+Settings/u);
    assert.ok(renderer.screen.getByRole("button", { name: "Close editor" }));
  }
  // The canvas itself shows the palette.
  const other = theme === "light" ? FULL_PALETTE : LIGHT_PALETTE;
  const own = [palette.canvas, palette.canvasMinimal];
  const canvases = renderer.frame.styles.map(({ background }) => background);
  assert.ok(
    canvases.some((background) => own.includes(background)),
    `the ${theme} canvas is painted`,
  );
  assert.equal(
    canvases.some((background) => [other.canvas, other.canvasMinimal].includes(background)),
    false,
    `the ${theme} frame has no other canvas`,
  );
}

const THEME_CARD = { light: "Synthryn Paper", dark: "Synthryn Dark" } as const;

const NAV_ORDER = ["general", "appearance", "layout", "profiles"] as const;

/** Opens a Settings nav section by position: the topbar also has a "Profiles" button, so the name is ambiguous. */
async function openSection(
  renderer: ReturnType<typeof testRender>,
  id: (typeof NAV_ORDER)[number],
): Promise<void> {
  const anchor = renderer.screen.getByRole("button", { name: "Appearance" }).node?.bounds;
  assert.ok(anchor, "Appearance nav item has no bounds");
  const row = anchor.row + NAV_ORDER.indexOf(id) - NAV_ORDER.indexOf("appearance");
  const result = await renderer.user.click(anchor.column + 1, row);
  assert.ok(result.ok, `${id} section could not be opened: ${renderer.screen.captureText()}`);
  assert.equal(baseCommandId(result.value.command?.commandId), `profile.shell.nav.${id}`);
  assert.ok((await renderer.user.idle()).ok);
}

/** The Settings shell shows the theme as the selected preset card of Appearance; compact views print it. */
async function expectTheme(
  renderer: ReturnType<typeof testRender>,
  theme: "light" | "dark",
): Promise<void> {
  if (renderer.screen.queryByRole("button", { name: "Models & accounts" }) === null) {
    await renderer.screen.waitForText(new RegExp(`Appearance: ${theme}`, "u"));
    return;
  }
  await openSection(renderer, "appearance");
  const card = await renderer.screen.waitFor(() => {
    const radio = renderer.screen.queryByRole("radio", { name: THEME_CARD[theme] });
    return radio?.node?.state.checked === true ? radio : null;
  });
  assert.ok(
    card,
    `${THEME_CARD[theme]} is not selected: ${Object.values(THEME_CARD)
      .map(
        (name) => `${name}=${renderer.screen.queryByRole("radio", { name })?.node?.state.checked}`,
      )
      .join(", ")}`,
  );
  await openSection(renderer, "profiles");
}

function createAppearanceFixture() {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-appearance-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let peer: RemoteProfilePeerWithTransfer | undefined;
  let profileReadiness: ReturnType<typeof createProfileLoadReadiness> | undefined;
  let initialProfileId: string | undefined;
  let workspace: ReturnType<typeof createClientWorkspace> | undefined;
  let renderer: ReturnType<typeof testRender> | undefined;
  let registry: MountedNode["registry"] | undefined;
  const ownedReadiness: ReturnType<typeof createProfileLoadReadiness>[] = [];
  let step = "initializing";

  function createReadiness(activePeer: RemoteProfilePeerWithTransfer) {
    const readiness = createProfileLoadReadiness(activePeer);
    ownedReadiness.push(readiness);
    return readiness;
  }

  // Minimal has no top bar, so no Profiles control is selected.
  let navigation: string | null = "Profiles";
  async function start(
    presentation: "full" | "minimal",
    holdProfileOpen = false,
    prepare?: (activePeer: RemoteProfilePeerWithTransfer) => Promise<void>,
    observeDiscard?: (
      args: Parameters<RemoteProfilePeerWithTransfer["discardProfileEditor"]>,
      request: ReturnType<RemoteProfilePeerWithTransfer["discardProfileEditor"]>,
    ) => void,
  ) {
    navigation = presentation === "minimal" ? null : "Profiles";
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
    if (prepare) await prepare(activePeer);
    profileReadiness = createReadiness(activePeer);
    let editorPeer = profileReadiness.editorPeer;
    if (observeDiscard) {
      const observe = observeDiscard;
      const originalEditorPeer = editorPeer;
      const discard = originalEditorPeer.discardProfileEditor?.bind(originalEditorPeer);
      if (discard)
        editorPeer = {
          ...originalEditorPeer,
          discardProfileEditor(
            ...args: Parameters<RemoteProfilePeerWithTransfer["discardProfileEditor"]>
          ) {
            const request = discard(...args);
            observe(args, request);
            return request;
          },
        };
    }
    const activeWorkspace = createClientWorkspace({
      initialSnapshotFrame: initial.snapshotFrame,
      initialSnapshot: initial.runtime,
      profilePeer: editorPeer,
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
    ({ renderer, registry } = mountNode(createElement(activeWorkspace.Frame), {
      viewport: { columns: 100, rows: 60 },
      actions: activeWorkspace.actions,
      keymap: activeWorkspace.keymap,
    }));
    return held;
  }

  async function clickButton(name: string, commandId: string): Promise<void> {
    if (!renderer || !workspace) throw new Error("native workspace is unavailable");
    const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(
      result.ok,
      `${name} could not be activated (${result.ok ? "ok" : result.error.code}): ${renderer.screen.captureText()}`,
    );
    assert.equal(baseCommandId(result.value.command?.commandId), commandId);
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
    await expectTheme(renderer, theme);
    assertProfilePalette(renderer, theme, navigation);
  }

  async function toggleTheme(theme: "light" | "dark"): Promise<void> {
    if (!renderer) throw new Error("native workspace is unavailable");
    const darkSwitch = renderer.screen.queryByRole("switch", { name: "Dark appearance" });
    if (darkSwitch === null) {
      await openSection(renderer, "appearance");
      const card = renderer.screen.getByRole("radio", { name: THEME_CARD[theme] });
      const action = await renderer.user.clickTarget(card);
      assert.ok(action.ok, `theme card failed: ${renderer.screen.captureText()}`);
      assert.equal(
        baseCommandId(action.value.command?.commandId),
        `profile.appearance.preset.${theme === "dark" ? "synthryn" : "paper"}`,
      );
      assert.ok(action.value.pointer?.activated);
      await renderer.user.idle();
      await openSection(renderer, "profiles");
    } else {
      const action = await renderer.user.clickTarget(darkSwitch);
      assert.ok(action.ok, `appearance switch failed: ${renderer.screen.captureText()}`);
      assert.equal(baseCommandId(action.value.command?.commandId), "profile.theme.toggle");
      assert.ok(action.value.pointer?.activated);
      await renderer.user.idle();
    }
    await expectTheme(renderer, theme);
    assertProfilePalette(renderer, theme, navigation);
  }

  async function selectProfile(profileId: string, name: string, theme: "light" | "dark") {
    if (!renderer || !workspace || !peer || !profileReadiness)
      throw new Error("native workspace profile readiness is unavailable");
    const currentProfileId = workspace.session.snapshot?.profile.id;
    assert.ok(currentProfileId);
    if (!peer.getProfileEditorState(currentProfileId)?.guard) {
      await profileReadiness.activate(currentProfileId, () =>
        clickButton("Open profile editor", "profile.editor.open"),
      );
      await renderer.user.idle();
      assert.ok(peer.getProfileEditorState(currentProfileId)?.guard);
    }
    await clickButton("Saved profiles", "profile.select.open");
    const option = await renderer.screen.waitFor(
      () => renderer?.screen.queryByRole("option", { name }) ?? null,
    );
    assert.ok(option, `${name} is missing from the profile selector`);
    const alreadySelected = renderer.screen.captureText().includes(`ID: ${profileId}`);
    const activeRenderer = renderer;
    const activePeer = peer;
    const activate = async (): Promise<void> => {
      const selected = await activeRenderer.user.clickTarget(option);
      assert.ok(
        selected.ok,
        `${name} could not be selected (${selected.ok ? "ok" : selected.error.code}): ${activeRenderer.screen.captureText()}`,
      );
      assert.equal(
        baseCommandId(selected.value.command?.commandId),
        activePeer.profileCommandId(profileId),
      );
      assert.ok(selected.value.pointer?.activated);
    };
    if (alreadySelected) await activate();
    else await profileReadiness.activate(profileId, activate);
    await renderer.user.idle();
    await renderer.screen.waitForText(new RegExp(`Profile: ${name}`, "u"));
    await expectTheme(renderer, theme);
    assertProfilePalette(renderer, theme, navigation);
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
    await expectTheme(renderer, "dark");
    return profile.id;
  }

  async function stop(): Promise<void> {
    if (renderer) {
      assert.equal(renderer.dispose().ok, true);
      renderer = undefined;
    }
    workspace?.dispose();
    workspace = undefined;
    await connection?.close();
    connection = undefined;
    if (application) {
      await application.waitForActiveDispatches();
      await application.close();
      application = undefined;
    }
  }

  return {
    start,
    stop,
    clickButton,
    showProfiles,
    toggleTheme,
    selectProfile,
    createProfile,
    createReadiness,
    stateDirectory,
    workspaceDirectory,
    setStep(name: string): void {
      step = name;
    },
    get peer() {
      assert.ok(peer, "profile peer is unavailable");
      return peer;
    },
    get renderer() {
      assert.ok(renderer, "native renderer is unavailable");
      return renderer;
    },
    get registry() {
      assert.ok(registry, "native action registry is unavailable");
      return registry;
    },
    get workspace() {
      assert.ok(workspace, "workspace is unavailable");
      return workspace;
    },
    get readiness() {
      assert.ok(profileReadiness, "profile readiness is unavailable");
      return profileReadiness;
    },
    get initialProfileId() {
      assert.ok(initialProfileId, "initial profile is unavailable");
      return initialProfileId;
    },
    async createProfileDefinition(name: string): Promise<string> {
      assert.ok(peer);
      const created = await peer.createProfile(name);
      assert.ok(created.status === "created");
      return created.profile.id;
    },
    diagnose(context: { diagnostic(message: string): void }, cause: unknown): void {
      context.diagnostic(
        JSON.stringify({
          step,
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          viewport: renderer
            ? { columns: renderer.frame.columns, rows: renderer.frame.rows }
            : null,
          frame: renderer?.screen.captureText() ?? null,
        }),
      );
    },
    async dispose(): Promise<void> {
      const failures: unknown[] = [];
      for (const readiness of ownedReadiness) {
        try {
          await readiness.dispose();
        } catch (cause) {
          failures.push(cause);
        }
      }
      try {
        await stop();
      } catch (cause) {
        failures.push(cause);
      }
      try {
        rmSync(temporary, { recursive: true, force: true });
      } catch (cause) {
        failures.push(cause);
      }
      if (failures.length) throw new AggregateError(failures, "Appearance fixture cleanup failed");
    },
  };
}

async function withAppearanceFixture(
  context: { diagnostic(message: string): void },
  run: (fixture: ReturnType<typeof createAppearanceFixture>) => Promise<void>,
): Promise<void> {
  const fixture = createAppearanceFixture();
  let failed = false;
  let primaryFailure: unknown;
  const secondaryFailures: unknown[] = [];
  try {
    await run(fixture);
  } catch (cause) {
    failed = true;
    primaryFailure = cause;
    try {
      fixture.diagnose(context, cause);
    } catch (diagnosticFailure) {
      secondaryFailures.push(diagnosticFailure);
    }
  }
  try {
    await fixture.dispose();
  } catch (cause) {
    secondaryFailures.push(cause);
  }
  if (secondaryFailures.length)
    throw new AggregateError(
      failed ? [primaryFailure, ...secondaryFailures] : secondaryFailures,
      "Appearance scenario or cleanup failed",
      { cause: failed ? primaryFailure : secondaryFailures[0] },
    );
  if (failed) throw primaryFailure;
}

void test(
  "profile appearance inheritance and user edits stay isolated through Discard",
  // The guarded multi-profile native journey measures 16.1s; allow bounded host variance.
  { timeout: 100_000 },
  async (context) => {
    await withAppearanceFixture(context, async (f) => {
      f.setStep("open Full with the existing Default profile");
      await f.start("full");
      const peer = f.peer;
      const renderer = f.renderer;
      const {
        createProfile,
        toggleTheme,
        selectProfile,
        clickButton,
        stateDirectory,
        workspaceDirectory,
      } = f;
      const defaultProfile = peer.listProfiles().find(({ label }) => label === "Default");
      assert.ok(defaultProfile);
      await f.showProfiles("dark");
      f.setStep("save a dark appearance source and follow it from Night");
      const sourceId = await createProfile("Night source");
      await peer.setAppearanceTheme(sourceId, "dark");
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

      f.setStep("preview Night's inherited dark appearance as an unsaved light override");
      await toggleTheme("light");
      assert.equal(peer.hasUnsavedChanges(nightId), true);
      assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "light");
      assert.equal(peer.resolveDraft(sourceId).sections.appearance.values["theme"], "dark");

      f.setStep("switch to Default without painting Night's draft");
      await selectProfile(defaultProfile.id, "Default", "dark");
      assert.equal(
        peer.resolveDraft(defaultProfile.id).sections.appearance.values["theme"],
        "dark",
      );
      assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "light");

      f.setStep("create Day without sharing Night's draft");
      const dayId = await createProfile("Day");
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "dark");
      f.setStep("discard Night's draft back to its saved dark appearance");
      await selectProfile(nightId, "Night", "light");
      await clickButton("Discard ALL profile changes", "profile.discard");
      await renderer.screen.waitForText(/Discarded ALL profile changes/u);
      assert.equal(peer.getProfileEditorState(nightId)?.guard, null);
      assert.ok((await renderer.user.idle()).ok);
      // The completed draft blocks Settings navigation, so the theme card is unreachable here; the palette and the peer values below carry the assertion.
      assertProfilePalette(renderer, "dark");
      assert.equal(peer.hasUnsavedChanges(nightId), false);
      assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "dark");
      const savedNight = openPrivateProfileStore({
        stateDirectory,
        workspaceDirectory,
      }).loadProfile(nightId);
      assert.ok(savedNight?.status === "available");
      assert.deepEqual(
        { ...savedNight.definition.sections.appearance?.source },
        {
          kind: "follow",
          profileId: sourceId,
          section: "appearance",
        },
      );
      assert.equal(peer.getProfileEditorState(nightId)?.guard, null);
      assert.equal(
        peer.resolveDraft(nightId).sections.appearance.provenance["/theme"]?.profileId,
        sourceId,
      );

      f.setStep("explicitly reenter the completed draft before permitted profile selection");
      await selectProfile(dayId, "Day", "dark");
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "dark");
      assert.equal(peer.hasUnsavedChanges(nightId), false);
    });
  },
);

void test(
  "profile appearance held replies preserve refusal and authoritative owner isolation",
  { timeout: 150_000 },
  async (context) => {
    await withAppearanceFixture(context, async (f) => {
      f.setStep("prepare real followed profiles for held-owner boundaries");
      let nightId: string | undefined;
      let dayId: string | undefined;
      const held = await f.start("full", true, async (activePeer) => {
        const sourceId = await f.createProfileDefinition("Night source");
        await activePeer.setAppearanceTheme(sourceId, "dark");
        assert.equal((await activePeer.saveDraft(sourceId)).status, "saved");
        nightId = await f.createProfileDefinition("Night");
        assert.equal(
          (await activePeer.setAppearanceFollowSource(nightId, sourceId)).status,
          "updated",
        );
        assert.equal((await activePeer.saveDraft(nightId)).status, "saved");
        await activePeer.setAppearanceTheme(nightId, "light");
        dayId = await f.createProfileDefinition("Day");
      });
      assert.ok(nightId);
      assert.ok(dayId);
      const peer = f.peer;
      const renderer = f.renderer;
      const workspace = f.workspace;
      const profileReadiness = f.readiness;
      const { selectProfile, clickButton } = f;
      await f.showProfiles("dark");
      assert.match(renderer.screen.captureText(), /Profile: Default/u);
      await selectProfile(dayId, "Day", "dark");
      if (!held) throw new Error("held profile readiness is unavailable");
      held.holdNextOpen(nightId);
      await clickButton("Saved profiles", "profile.select.open");
      const nightOption = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("option", { name: "Night" }) ?? null,
      );
      assert.ok(nightOption);
      const selectNight = profileReadiness.activate(nightId, async () => {
        const selection = await renderer.user.clickTarget(nightOption);
        assert.ok(
          selection.ok,
          `Night selection failed (${selection.ok ? "ok" : selection.error.code})`,
        );
        return selection;
      });
      const heldOpen = held.waitForHeldOpen();
      await Promise.race([heldOpen, selectNight.then(() => heldOpen)]);
      let nightOpenIsHeld = true;
      try {
        assert.equal(workspace.session.snapshot?.profile.id, nightId);
        f.setStep("refuse UI and originless Day selection while Night open is held");
        assert.equal(
          renderer.screen.getByRole("button", { name: "Saved profiles" }).node?.state.disabled,
          true,
        );
        const dayCommandId = peer.profileCommandId(dayId);
        // The saved-profile row owns its select command; a row that left the tree has no handler.
        const selectDay = f.registry.getHandler(liveCommandId(f.registry, dayCommandId));
        await dispatchRefused(
          async () => {
            await selectDay?.({
              actionId: "0",
              commandId: dayCommandId,
              inputRoute: "programmatic",
              nodeId: "0",
            });
          },
          () => workspace.session.snapshot?.profile.id,
        );
        assert.equal(workspace.session.snapshot?.profile.id, nightId);
        assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "light");
        assert.equal(peer.hasUnsavedChanges(nightId), true);
        held.releaseOpen();
        nightOpenIsHeld = false;
        const nightSelection = await selectNight;
        assert.ok(nightSelection.ok);
        assert.equal(
          baseCommandId(nightSelection.value.command?.commandId),
          peer.profileCommandId(nightId),
        );
        await renderer.user.idle();
        await selectProfile(dayId, "Day", "dark");
      } finally {
        if (nightOpenIsHeld) held.releaseOpen();
      }
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Profile: Day/u);
      await expectTheme(renderer, "dark");
      assertProfilePalette(renderer, "dark");

      f.setStep(
        "late real Night response cannot paint a standalone editor after authoritative Day replacement",
      );
      const staleReadiness = f.createReadiness(peer);
      held.holdNextOpen(nightId);
      const staleNightLoad = staleReadiness.expectNextProfileDraft(nightId);
      const staleEditor = createProfileEditor(
        { id: nightId, label: "Night" },
        staleReadiness.editorPeer,
        () => {},
      );
      let staleRenderer: ReturnType<typeof testRender> | undefined;
      let unsubscribePreview: (() => void) | undefined;
      const projectedProfiles: string[] = [];
      try {
        staleRenderer = renderView(staleEditor.source, { viewport: { columns: 100, rows: 32 } });
        await held.waitForHeldOpen();
        const staleDayLoad = staleReadiness.expectNextProfileDraft(dayId);
        unsubscribePreview = staleEditor.source.subscribe(() => {
          const preview = staleEditor.appearancePreview();
          if (preview) projectedProfiles.push(preview.profileId);
        });
        staleEditor.updateSelectedProfile({ id: dayId, label: "Day" });
        held.releaseOpen();
        await Promise.all([staleNightLoad, staleDayLoad]);
        await staleEditor.source.whenIdle();
        await staleRenderer.user.idle();
        await expectTheme(staleRenderer, "dark");
        assert.equal(staleEditor.appearancePreview()?.profileId, dayId);
        assert.equal(staleEditor.appearancePreview()?.theme, "dark");
        assert.equal(projectedProfiles.includes(nightId), false);
        assert.ok(projectedProfiles.includes(dayId));
        assert.match(staleRenderer.screen.captureText(), /Profile: Day/u);
        assert.equal(peer.resolveDraft(nightId).sections.appearance.values["theme"], "light");
        assert.equal(peer.hasUnsavedChanges(nightId), true);
      } catch (cause) {
        context.diagnostic(
          JSON.stringify({
            phase: "standalone real-peer late owner response",
            projectedProfiles: projectedProfiles.slice(-12),
            preview: staleEditor.appearancePreview() ?? null,
            frame: staleRenderer?.screen.captureText().slice(0, 4096) ?? null,
          }),
        );
        throw cause;
      } finally {
        held.cancelPendingOpen();
        unsubscribePreview?.();
        try {
          if (staleRenderer) assert.equal(staleRenderer.dispose().ok, true);
        } finally {
          staleEditor.dispose();
        }
      }
    });
  },
);

void test(
  "profile appearance Save survives runtime restart and Minimal discard exit",
  { timeout: 150_000 },
  async (context) => {
    await withAppearanceFixture(context, async (f) => {
      f.setStep("prepare Day for the real Full Save and runtime restart journey");
      let dayId: string | undefined;
      await f.start("full", false, async () => {
        dayId = await f.createProfileDefinition("Day");
      });
      assert.ok(dayId);
      let peer = f.peer;
      let renderer = f.renderer;
      const { start, stop, selectProfile, toggleTheme, clickButton } = f;
      await f.showProfiles("dark");
      assert.match(renderer.screen.captureText(), /Profile: Default/u);
      f.setStep("save Day's light appearance and close the owning runtime");
      await selectProfile(dayId, "Day", "dark");
      await toggleTheme("light");
      await clickButton("Save ALL profile changes", "profile.save");
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/\bSaved\b/u);
      assert.equal(peer.getProfileEditorState(dayId)?.guard, null);
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "light");
      assert.equal(peer.hasUnsavedChanges(dayId), false);
      await stop();

      f.setStep("reopen the real runtime and restore Day's saved appearance in Minimal");
      type DiscardCall = {
        sequence: number;
        args: Parameters<RemoteProfilePeerWithTransfer["discardProfileEditor"]>;
        request: ReturnType<RemoteProfilePeerWithTransfer["discardProfileEditor"]>;
        settled: "pending" | "fulfilled" | "rejected";
        failure?: unknown;
      };
      let discardSequence = 0;
      let latestDiscard: DiscardCall | undefined;
      let publishDiscard: ((call: DiscardCall) => void) | undefined;
      await start("minimal", false, undefined, (args, request) => {
        const call: DiscardCall = {
          sequence: ++discardSequence,
          args,
          request,
          settled: "pending",
        };
        latestDiscard = call;
        void request.then(
          () => {
            call.settled = "fulfilled";
            return undefined;
          },
          (cause: unknown) => {
            call.settled = "rejected";
            call.failure = cause;
            return undefined;
          },
        );
        publishDiscard?.(call);
      });
      peer = f.peer;
      renderer = f.renderer;
      const profileReadiness = f.readiness;
      const initialProfileId = f.initialProfileId;
      assert.ok(peer);
      assert.ok(renderer);
      // Minimal has no top bar; Profiles is a palette command.
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      await renderer.user.idle();
      const scoped = renderer.screen.getByRole("textbox", { name: "Scoped search" });
      assert.ok((await renderer.user.clickTarget(scoped)).ok);
      assert.ok((await renderer.user.fill("@commands Profiles")).ok);
      await renderer.user.idle();
      const entry = renderer.screen.getByRole("listitem", { name: "Profiles" });
      assert.ok((await renderer.user.clickTarget(entry)).ok, renderer.screen.captureText());
      assert.ok((await renderer.user.idle()).ok);
      await profileReadiness.waitForProfileDraft(initialProfileId);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: (dark|light)/u);
      const initialTheme = /Appearance: (dark|light)/u.exec(renderer.screen.captureText())?.[1];
      assert.ok(initialTheme === "dark" || initialTheme === "light");
      assertProfilePalette(renderer, initialTheme, null);
      await selectProfile(dayId, "Day", "light");
      assert.equal((await renderer.user.resize({ columns: 40, rows: 24 })).ok, true);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: light/u);
      assertProfilePalette(renderer, "light", null);

      f.setStep("preview dark and discard back to persisted light appearance");
      await toggleTheme("dark");
      await clickButton("Close editor", "profile.close.request");
      await renderer.screen.waitForText(/Save changes before closing\?/u);
      const expectedGuard = peer.getProfileEditorState(dayId)?.guard;
      assert.ok(expectedGuard);
      assert.equal(expectedGuard.profileId, dayId);
      assert.equal(f.workspace.session.snapshot?.profile.id, dayId);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Discard ALL profile changes and close" }).node
          ?.state.disabled,
        false,
      );
      const previousDiscardSequence = discardSequence;
      let entryTimer: ReturnType<typeof setTimeout> | undefined;
      let requestTimer: ReturnType<typeof setTimeout> | undefined;
      let cancelEntry!: (cause: unknown) => void;
      const entered = new Promise<DiscardCall>((resolve, reject) => {
        publishDiscard = (call) => {
          clearTimeout(entryTimer);
          resolve(call);
        };
        cancelEntry = (cause) => {
          clearTimeout(entryTimer);
          publishDiscard = undefined;
          reject(cause);
        };
        entryTimer = setTimeout(
          () => cancelEntry(new Error("Minimal Discard consumer entry missing within 5000ms")),
          5000,
        );
      });
      const entryOutcome: Promise<{ call: DiscardCall } | { failure: unknown }> = entered.then(
        (call) => ({ call }),
        (failure: unknown) => ({ failure }),
      );
      try {
        await clickButton("Discard ALL profile changes and close", "profile.close.discard");
        const outcome = await entryOutcome;
        if ("failure" in outcome) throw outcome.failure;
        const call = outcome.call;
        assert.equal(call.sequence, previousDiscardSequence + 1);
        assert.equal(call.args[0], dayId);
        assert.deepEqual(call.args[1], expectedGuard);
        const reply = await Promise.race([
          call.request,
          new Promise<never>((_resolve, reject) => {
            requestTimer = setTimeout(
              () => reject(new Error("Minimal Discard consumer reply missing within 5000ms")),
              5000,
            );
          }),
        ]);
        assert.ok("result" in reply);
        assert.equal(reply.result.status, "discarded");
        assert.equal(reply.result.editorState?.profileId, dayId);
        assert.equal(reply.result.editorState?.guard, null);
      } catch (cause) {
        cancelEntry(cause);
        await entryOutcome;
        const failures: unknown[] = [cause];
        if (latestDiscard?.settled === "rejected" && latestDiscard.failure !== cause)
          failures.push(latestDiscard.failure);
        try {
          context.diagnostic(
            JSON.stringify({
              phase: "Minimal Discard consumer join",
              invocation: latestDiscard?.sequence ?? null,
              settled: latestDiscard?.settled ?? "not-entered",
            }),
          );
        } catch (diagnosticFailure) {
          failures.push(diagnosticFailure);
        }
        if (failures.length > 1) {
          const failure = new AggregateError(
            failures,
            "Native Discard, consumer or diagnostic failed",
            { cause },
          );
          throw failure;
        }
        throw cause;
      } finally {
        publishDiscard = undefined;
        clearTimeout(entryTimer);
        clearTimeout(requestTimer);
      }
      assert.ok((await renderer.user.idle()).ok);
      const sessionInput = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("textbox", { name: "Message input" }) ?? null,
      );
      assert.ok(sessionInput);
      assert.equal(
        renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }),
        null,
      );
      assert.equal(peer.getProfileEditorState(dayId)?.guard, null);
      assertProfilePalette(renderer, "light", null);
      assert.equal(peer.resolveDraft(dayId).sections.appearance.values["theme"], "light");
      assert.equal(peer.hasUnsavedChanges(dayId), false);
    });
  },
);

void test(
  "Settings opens before a slow profile read and a disconnected Settings exits keeping its draft",
  { timeout: 100_000 },
  async (context) => {
    await withAppearanceFixture(context, async (f) => {
      const held = await f.start("full", true);
      if (!held) throw new Error("held profile readiness is unavailable");
      const { renderer, workspace } = f;
      const profileId = f.initialProfileId;
      const sectionOpen = () =>
        renderer.screen.queryByRole("textbox", { name: "New profile name" });

      f.setStep("navigate while the draft read is held");
      held.holdNextOpen(profileId);
      await f.clickButton("Profiles", "workspace.profiles");
      await held.waitForHeldOpen();
      assert.ok(renderer.screen.getByRole("button", { name: "Close editor" }));
      assert.equal(renderer.screen.queryByRole("textbox", { name: "Message input" }), null);
      assert.equal(sectionOpen(), null);
      held.releaseOpen();
      await f.readiness.waitForProfileDraft(profileId);
      assert.ok(
        await renderer.screen.waitFor(() =>
          renderer.screen.getByRole("textbox", { name: "New profile name" }),
        ),
        "Profiles section selected when ready",
      );

      f.setStep("a navigation that left Settings must not select a section when the read lands");
      await f.clickButton("Close editor", "profile.close.request");
      await renderer.screen.waitFor(() =>
        renderer.screen.getByRole("textbox", { name: "Message input" }),
      );
      held.holdNextOpen(profileId);
      await f.clickButton("Profiles", "workspace.profiles");
      await held.waitForHeldOpen();
      assert.ok(renderer.screen.getByRole("button", { name: "Close editor" }));
      await workspace.actions["workspace.session"]?.();
      await renderer.user.idle();
      assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
      held.releaseOpen();
      await f.readiness.waitForProfileDraft(profileId);
      assert.ok((await renderer.user.idle()).ok);
      assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
      assert.equal(sectionOpen(), null);

      f.setStep("a disconnected Settings can be left and keeps its draft");
      await f.clickButton("Profiles", "workspace.profiles");
      assert.ok(
        await renderer.screen.waitFor(() =>
          renderer.screen.getByRole("textbox", { name: "New profile name" }),
        ),
      );
      await f.toggleTheme("light");
      assert.equal(f.peer.hasUnsavedChanges(profileId), true);
      // An unsaved-changes prompt open at disconnect must not trap the user in Settings.
      await f.clickButton("Close editor", "profile.close.request");
      assert.ok(
        await renderer.screen.waitFor(() =>
          renderer.screen.getByRole("dialog", { name: "Unsaved profile changes" }),
        ),
      );
      const discardBeforeDisconnect = mountedAction(f.registry, "profile.close.discard");
      workspace.session.setConnection("disconnected");
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(
        renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }),
        null,
      );
      // The prompt's answer, retained from before the disconnect, must not discard the draft.
      const draftEffect = () => [
        f.peer.hasUnsavedChanges(profileId),
        f.peer.resolveDraft(profileId).sections.appearance.values["theme"],
      ];
      await dispatchRefused(async () => discardBeforeDisconnect(), draftEffect);
      assert.deepEqual(draftEffect(), [true, "light"]);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Close editor" }).node?.state.disabled,
        false,
      );
      await f.clickButton("Close editor", "profile.close.request");
      assert.ok(
        await renderer.screen.waitFor(() =>
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        ),
      );
      assert.equal(
        renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" }),
        null,
      );
      assert.equal(f.peer.hasUnsavedChanges(profileId), true);
      assert.equal(f.peer.resolveDraft(profileId).sections.appearance.values["theme"], "light");
    });
  },
);

void test(
  "a palette-painted profile Select still selects a profile and applies its theme",
  { timeout: 100_000 },
  async (context) => {
    await withAppearanceFixture(context, async (f) => {
      await f.start("full");
      const defaultProfile = f.peer.listProfiles().find(({ label }) => label === "Default");
      assert.ok(defaultProfile);
      await f.showProfiles("dark");
      const dayId = await f.createProfile("Day");
      await f.toggleTheme("light");
      // The Select's option rows are painted by palette-kit; picking one must still reach the owner.
      await f.selectProfile(defaultProfile.id, "Default", "dark");
      assert.equal(f.workspace.session.snapshot?.profile.id, defaultProfile.id);
      await f.selectProfile(dayId, "Day", "light");
      assert.equal(f.workspace.session.snapshot?.profile.id, dayId);
      assert.equal(f.peer.resolveDraft(dayId).sections.appearance.values["theme"], "light");
    });
  },
);

const DISCONNECTS = [
  [
    "session.setConnection('disconnected')",
    (workspace: ReturnType<typeof createClientWorkspace>) =>
      workspace.session.setConnection("disconnected"),
  ],
  [
    "workspace.disconnect()",
    (workspace: ReturnType<typeof createClientWorkspace>) => workspace.disconnect(),
  ],
] as const;

for (const [label, disconnect] of DISCONNECTS) {
  void test(
    `handlers retained from before ${label} leave the Settings draft unchanged`,
    // Solo runs take 46-72 s (real runtime, a dozen Settings journeys); a loaded sweep needs more.
    { timeout: 200_000 },
    async (context) => {
      await withAppearanceFixture(context, async (f) => {
        await f.start("full");
        const { renderer, peer } = f;
        await f.showProfiles("dark");

        const theme = (target: string) =>
          peer.resolveDraft(target).sections.appearance.values["theme"];
        const act = async (commandId: string) => {
          await mountedAction(f.registry, commandId)();
          assert.ok((await renderer.user.idle()).ok);
        };
        const fillName = async (value: string) => {
          const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
          assert.ok((await renderer.user.clickTarget(input)).ok);
          assert.ok((await renderer.user.fill(value)).ok);
          assert.ok((await renderer.user.idle()).ok);
        };

        // Positive controls: while connected each retained handler does change something. A completed
        // Save or Discard blocks further edits of that draft, so each runs on a profile of its own.
        const discarded = await f.createProfile("Discarded");
        const saved = await f.createProfile("Saved");
        let id = await f.createProfile("Probe");
        await f.selectProfile(discarded, "Discarded", "dark");
        await f.toggleTheme("light");
        await act("profile.discard");
        assert.equal(peer.hasUnsavedChanges(discarded), false);
        await f.selectProfile(saved, "Saved", "dark");
        await f.toggleTheme("light");
        await act("profile.save");
        assert.equal(peer.hasUnsavedChanges(saved), false);
        await f.selectProfile(id, "Probe", "dark");
        await f.toggleTheme("light");
        await act("profile.delete.request");
        assert.ok(renderer.screen.getByRole("dialog", { name: "Delete profile" }));
        await f.clickButton("Keep profile", "profile.delete.cancel");
        const profilesBefore = peer.listProfiles().length;
        await fillName("Created by control");
        await act("profile.create");
        assert.equal(peer.listProfiles().length, profilesBefore + 1);
        id = f.workspace.session.snapshot?.profile.id ?? id;
        await f.toggleTheme("light");
        await fillName("Created while disconnected");
        // The full Settings shell has no "Dark appearance" switch; the compact view (99 columns) owns profile.theme.toggle.
        assert.ok((await renderer.user.resize({ columns: 99, rows: 60 })).ok);
        assert.ok((await renderer.user.idle()).ok);
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
          "Created while disconnected",
        );
        await act("profile.theme.toggle");
        assert.equal(theme(id), "dark");
        await act("profile.theme.toggle");
        assert.equal(theme(id), "light");

        const retained = Object.fromEntries(
          [
            "profile.save",
            "profile.discard",
            "profile.create",
            "profile.delete.request",
            "profile.theme.toggle",
          ].map((commandId) => [commandId, mountedAction(f.registry, commandId)]),
        );
        const effect = () => [
          peer.hasUnsavedChanges(id),
          theme(id),
          peer.listProfiles().map((profile) => profile.id),
          renderer.screen.queryByRole("dialog") !== null,
        ];
        const draft = JSON.stringify(effect());
        assert.equal(peer.hasUnsavedChanges(id), true);

        disconnect(f.workspace);
        assert.ok((await renderer.user.idle()).ok);
        for (const [commandId, handler] of Object.entries(retained)) {
          await dispatchRefused(async () => handler(), effect);
          assert.equal(JSON.stringify(effect()), draft, `${commandId} changed the draft`);
        }
      });
    },
  );
}
