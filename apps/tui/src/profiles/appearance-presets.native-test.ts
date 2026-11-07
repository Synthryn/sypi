import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithTransfer,
  type RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { FULL_PALETTE, LIGHT_PALETTE } from "../presentation/full.tsx";
import { createClientWorkspace } from "../app/client-app.tsx";
import {
  prepareFullPresentation,
  prepareMinimalPresentation,
  appearanceTextColor,
  selectPresentation,
  type PresentationMode,
  type PresentationPalette,
} from "../presentation/select.ts";
import { presentationPalette, sypiTheme } from "../presentation/theme.ts";
import { baseCommandId } from "../../../../tests/helpers/action-spy.ts";
await prepareFullPresentation();
await prepareReactSurfaces();

await prepareMinimalPresentation();

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createRpcResponseBarrier(connection: PrivateLocalConnection) {
  let target: { readonly method: string; readonly profileId: string } | undefined;
  let ready: Promise<void> | undefined;
  let signalReady: (() => void) | undefined;
  let releaseResponse: (() => void) | undefined;

  const wrapped: PrivateLocalConnection = {
    sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      const params = request.kind === "request" ? request.params : undefined;
      if (
        !target ||
        request.kind !== "request" ||
        request.method !== target.method ||
        !record(params) ||
        params["profileId"] !== target.profileId
      )
        return connection.sendFrame(frame);

      target = undefined;
      return connection.sendFrame(frame).then(
        (response) =>
          new Promise<Uint8Array>((resolve) => {
            releaseResponse = () => resolve(response);
            signalReady?.();
            signalReady = undefined;
          }),
      );
    },
    onFrame: (listener) => connection.onFrame(listener),
    onDisconnect: (listener) => connection.onDisconnect?.(listener) ?? (() => {}),
    close: () => connection.close(),
  };

  return {
    connection: wrapped,
    holdNext(method: string, profileId: string): void {
      target = { method, profileId };
      ready = new Promise<void>((resolve) => {
        signalReady = resolve;
      });
      releaseResponse = undefined;
    },
    waitUntilHeld(): Promise<void> {
      if (!ready) throw new Error("no private RPC response was scheduled for holding");
      return ready;
    },
    release(): void {
      const release = releaseResponse;
      releaseResponse = undefined;
      release?.();
    },
  };
}

function createProfileLoadReadiness(peer: RemoteProfilePeerWithTransfer) {
  const loaded = new Set<string>();
  const failures = new Map<string, unknown>();
  const waiters = new Map<
    string,
    Array<{
      readonly resolve: () => void;
      readonly reject: (cause: unknown) => void;
    }>
  >();

  function markLoaded(profileId: string): void {
    loaded.add(profileId);
    failures.delete(profileId);
    for (const waiter of waiters.get(profileId) ?? []) waiter.resolve();
    waiters.delete(profileId);
  }

  const editorPeer: RemoteProfilePeerWithTransfer = {
    ...peer,
    async openProfileEditor(profileId, expectedGuard) {
      try {
        const opened = await peer.openProfileEditor(profileId, expectedGuard);
        if ("result" in opened) {
          assert.equal(opened.result.status, "opened");
          assert.ok(opened.result.editorState?.guard);
        } else assert.equal(opened.status, "stale");
        markLoaded(profileId);
        return opened;
      } catch (cause) {
        failures.set(profileId, cause);
        for (const waiter of waiters.get(profileId) ?? []) waiter.reject(cause);
        waiters.delete(profileId);
        throw cause;
      }
    },
  };

  function wait(profileId: string): Promise<void> {
    if (loaded.has(profileId)) return Promise.resolve();
    if (failures.has(profileId)) return Promise.reject(failures.get(profileId));
    return new Promise<void>((resolve, reject) => {
      const pending = waiters.get(profileId) ?? [];
      pending.push({ resolve, reject });
      waiters.set(profileId, pending);
    });
  }

  return {
    editorPeer,
    wait,
    expectNext(profileId: string): Promise<void> {
      loaded.delete(profileId);
      failures.delete(profileId);
      return wait(profileId);
    },
  };
}

function assertVisibleBounds(
  renderer: ReturnType<typeof testRender>,
  role: "button" | "switch",
  name: string,
  columns: number,
  rows: number,
): void {
  const bounds = renderer.screen.getByRole(role, { name }).node?.bounds;
  assert.ok(bounds, `${name} has no visible native bounds`);
  assert.ok(
    bounds.column >= 0 &&
      bounds.row >= 0 &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.column + bounds.width <= columns &&
      bounds.row + bounds.height <= rows,
    `${name} is outside ${columns}x${rows}:\n${renderer.screen.captureText()}`,
  );
}

function assertSelectedNavigation(
  renderer: ReturnType<typeof testRender>,
  name: string,
  palette: PresentationPalette,
): void {
  // The selected top-bar control keeps the canvas and paints its label in the profile accent.
  const background = palette.canvas;
  const foreground = appearanceTextColor(palette.indigo, palette.canvas, palette.contrast);
  const bounds = renderer.screen.getByRole("button", { name }).node?.bounds;
  assert.ok(bounds, `${name} navigation control is not visible`);
  const styles = renderer.frame.spans.flatMap((span) => {
    if (
      span.row < bounds.row ||
      span.row >= bounds.row + bounds.height ||
      span.startColumn >= bounds.column + bounds.width ||
      span.startColumn + span.width <= bounds.column
    )
      return [];
    const style = renderer.frame.styles.find(({ id }) => id === span.styleId);
    assert.ok(style);
    return [style];
  });
  assert.ok(
    styles.some((style) => style.background === background && style.foreground === foreground),
    `${name} did not retain its selected ${background} appearance`,
  );
}

void test(
  "appearance preset recipes preserve drafts and restricted-color controls",
  { timeout: 120_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-appearance-presets-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });

    let application: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let barrier: ReturnType<typeof createRpcResponseBarrier> | undefined;
    let peer: RemoteProfilePeerWithTransfer | undefined;
    let readiness: ReturnType<typeof createProfileLoadReadiness> | undefined;
    let workspace: ReturnType<typeof createClientWorkspace> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    let defaultProfileId: string | undefined;
    let sourceProfileId: string | undefined;
    let childProfileId: string | undefined;
    let savedChildRevision: string | undefined;
    let step = "initialize";

    async function start(
      mode: PresentationMode,
      viewport: { readonly columns: number; readonly rows: number },
      styleEnvironment?: {
        readonly ascii: true;
        readonly colorDepth: "monochrome";
        readonly colorScheme: "dark";
        readonly noColor: true;
      },
      holdInitialProfileOpen = false,
    ): Promise<void> {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
      });
      const rawConnection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const activeBarrier = createRpcResponseBarrier(rawConnection);
      barrier = activeBarrier;
      connection = activeBarrier.connection;
      const activeConnection = connection;
      peer = createRemoteProfilePeer(activeConnection);
      let initial: RemoteWorkspaceSnapshot = await peer.openWorkspace();
      if (defaultProfileId === undefined) defaultProfileId = initial.runtime.profile.id;

      if (sourceProfileId === undefined || childProfileId === undefined) {
        const source = await peer.createProfile("Preset source");
        if (source.status !== "created") throw new Error("appearance source creation failed");
        sourceProfileId = source.profile.id;
        await peer.setAppearanceTheme(sourceProfileId, "dark");
        await peer.setAppearanceSettings(sourceProfileId, {
          updates: {
            colors: { canvas: "#111111", surface: "#222222", muted: "#b8b8b8" },
          },
        });
        assert.equal((await peer.saveDraft(sourceProfileId)).status, "saved");

        const child = await peer.createProfile("Preset child");
        if (child.status !== "created") throw new Error("appearance child creation failed");
        childProfileId = child.profile.id;
        assert.equal(
          (await peer.setAppearanceFollowSource(childProfileId, sourceProfileId)).status,
          "updated",
        );
        assert.equal((await peer.saveDraft(childProfileId)).status, "saved");
      }

      if (mode === "minimal" && childProfileId !== undefined) {
        initial = await peer.selectProfile(childProfileId);
      } else {
        initial = await peer.openWorkspace();
      }
      readiness = createProfileLoadReadiness(peer);
      if (holdInitialProfileOpen && childProfileId !== undefined)
        activeBarrier.holdNext("client.profile.open", childProfileId);
      workspace = createClientWorkspace({
        initialSnapshotFrame: initial.snapshotFrame,
        initialSnapshot: initial.runtime,
        profilePeer: readiness.editorPeer,
        requestResync: (reason) => {
          throw new Error(`unexpected runtime resynchronization: ${reason}`);
        },
        sendFrame: async (frame) => {
          const response = parseRpcEnvelope(await activeConnection.sendFrame(frame));
          if (response.kind !== "response") throw new Error("runtime omitted response");
          if ("error" in response) throw new Error(response.error.message);
        },
        presentationMode: mode,
        presentation: selectPresentation(mode),
      });
      renderer = renderNode(createElement(workspace.Frame), {
        viewport,
        actions: workspace.actions,
        keymap: workspace.keymap,
        ...(mode === "minimal" ? { theme: sypiTheme() } : {}),
        ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
      });
      assert.equal(renderer.native.acknowledgement.accepted, true);
    }

    async function stop(): Promise<void> {
      barrier?.release();
      if (renderer) {
        assert.equal(renderer.dispose().ok, true);
        renderer = undefined;
      }
      workspace?.dispose();
      workspace = undefined;
      await connection?.close();
      connection = undefined;
      barrier = undefined;
      if (application) {
        await application.waitForActiveDispatches();
        await application.close();
        application = undefined;
      }
    }

    async function clickButton(name: string, commandId: string): Promise<void> {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const target = renderer.screen.getByRole("button", { name });
      assert.equal(target.node?.state.disabled, false, `${name} is disabled`);
      const result = await renderer.user.clickTarget(target);
      assert.ok(
        result.ok,
        `${name} could not be activated: ${result.ok ? "" : `${result.error.code} ${result.error.received.join(", ")}`}\n${renderer.screen.captureText()}`,
      );
      assert.equal(baseCommandId(result.value.command?.commandId), commandId);
      assert.equal(result.value.pointer?.activated, true);
      assert.ok((await renderer.user.idle()).ok);
    }

    /** Full has Session and Profiles buttons in its top bar; Minimal reaches them through the palette. */
    async function navigate(name: "Session" | "Profiles"): Promise<void> {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const commandId = name === "Session" ? "workspace.session" : "workspace.profiles";
      if (renderer.screen.queryByRole("button", { name })) return clickButton(name, commandId);
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      assert.ok((await renderer.user.idle()).ok);
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Scoped search" }),
          )
        ).ok,
      );
      assert.ok((await renderer.user.fill(`@commands ${name}`)).ok);
      assert.ok((await renderer.user.idle()).ok);
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("listitem", { name }))).ok,
      );
      assert.ok((await renderer.user.idle()).ok);
    }

    async function openProfiles(): Promise<void> {
      if (!renderer || !readiness || !defaultProfileId)
        throw new Error("profile editor readiness is unavailable");
      await navigate("Profiles");
      await readiness.wait(defaultProfileId);
      assert.ok((await renderer.user.idle()).ok);
    }

    async function selectProfile(profileId: string, label: string): Promise<void> {
      if (!renderer || !peer || !readiness)
        throw new Error("profile selection dependencies are unavailable");
      await clickButton("Saved profiles", "profile.select.open");
      const option = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("option", { name: label }) ?? null,
      );
      assert.ok(option, `${label} is missing from the saved profiles`);
      const loaded = readiness.expectNext(profileId);
      const result = await renderer.user.clickTarget(option);
      assert.ok(result.ok, `${label} could not be selected`);
      assert.equal(
        baseCommandId(result.value.command?.commandId),
        peer.profileCommandId(profileId),
      );
      assert.equal(result.value.pointer?.activated, true);
      await loaded;
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(new RegExp(`Profile: ${label}`, "u"));
    }

    try {
      step = "open Full and select a child inheriting a saved dark palette";
      await start("full", { columns: 99, rows: 32 });
      if (
        !renderer ||
        !peer ||
        !workspace ||
        !readiness ||
        !barrier ||
        !defaultProfileId ||
        !childProfileId
      )
        throw new Error("profile preset test setup is incomplete");
      const fullBarrier = barrier;
      await openProfiles();
      await selectProfile(childProfileId, "Preset child");
      await clickButton("Edit optional appearance", "profile.appearance.optional.toggle");
      assert.equal(peer.getAppearanceSourceKind(childProfileId), "follow");
      assert.equal(peer.getAppearanceFollowSourceId(childProfileId), sourceProfileId);
      assert.equal(
        peer.resolveDraft(childProfileId).sections.appearance.provenance["/theme"]?.profileId,
        sourceProfileId,
      );

      step = "hold a real preset settings response while the workspace switches profiles";
      fullBarrier.holdNext("client.profile.appearance.settings.set", childProfileId);
      const paperButton = renderer.screen.getByRole("button", {
        name: "Preview Paper palette",
      });
      const paperPreview = renderer.user.clickTarget(paperButton);
      await fullBarrier.waitUntilHeld();
      const switched = await peer.selectProfile(defaultProfileId);
      workspace.updateSnapshot(
        switched.runtime,
        switched.snapshotFrame,
        switched.pendingApproval,
        switched.activeStop,
        switched.nextDestination,
      );
      assert.equal(workspace.session.snapshot?.profile.id, defaultProfileId);
      assert.equal(
        peer.resolveDraft(defaultProfileId).sections.appearance.values["colors"],
        undefined,
      );
      fullBarrier.release();
      const paperReceipt = await paperPreview;
      assert.ok(paperReceipt.ok);
      assert.equal(
        baseCommandId(paperReceipt.value.command?.commandId),
        "profile.appearance.preset.paper",
      );
      assert.ok(paperReceipt.value.pointer?.activated);
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(peer.resolveDraft(childProfileId).sections.appearance.values["theme"], "light");
      const paperColors = peer.resolveDraft(childProfileId).sections.appearance.values["colors"];
      assert.ok(record(paperColors));
      assert.equal(paperColors["canvas"], `#${LIGHT_PALETTE.canvas.slice("truecolor:".length)}`);
      assert.equal(
        peer.resolveDraft(defaultProfileId).sections.appearance.values["colors"],
        undefined,
      );

      step = "verify the preset cannot paint the newly selected workspace profile";
      await navigate("Session");
      assert.equal(workspace.session.snapshot?.profile.id, defaultProfileId);
      assertSelectedNavigation(renderer, "Session", FULL_PALETTE);
      await navigate("Profiles");
      const selectedChild = await peer.selectProfile(childProfileId);
      workspace.updateSnapshot(
        selectedChild.runtime,
        selectedChild.snapshotFrame,
        selectedChild.pendingApproval,
        selectedChild.activeStop,
        selectedChild.nextDestination,
      );
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(workspace.session.snapshot?.profile.id, childProfileId);
      await navigate("Session");
      assertSelectedNavigation(renderer, "Session", LIGHT_PALETTE);
      await navigate("Profiles");

      step = "discard Paper and restore inherited values, then preview Midnight";
      await clickButton("Discard ALL profile changes", "profile.discard");
      await renderer.screen.waitForText(/Discarded ALL profile changes/u);
      const restored = peer.resolveDraft(childProfileId);
      assert.equal(restored.sections.appearance.values["theme"], "dark");
      assert.equal(restored.sections.appearance.provenance["/theme"]?.profileId, sourceProfileId);
      assert.equal(
        restored.sections.appearance.provenance["/colors/canvas"]?.profileId,
        sourceProfileId,
      );
      assert.equal(restored.sections.appearance.provenance["/colors/canvas"]?.kind, "saved");
      const reopenedChild = readiness.expectNext(childProfileId);
      await clickButton("Open profile editor", "profile.editor.open");
      await reopenedChild;
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(peer.getAppearanceSourceKind(childProfileId), "follow");

      await clickButton("Preview Midnight palette", "profile.appearance.preset.midnight");
      assert.equal(peer.resolveDraft(childProfileId).sections.appearance.values["theme"], "dark");
      const midnightColors = peer.resolveDraft(childProfileId).sections.appearance.values["colors"];
      assert.ok(record(midnightColors));
      assert.equal(midnightColors["canvas"], "#191b22");
      assert.equal(
        peer.resolveDraft(childProfileId).sections.appearance.provenance["/colors/canvas"]
          ?.profileId,
        childProfileId,
      );
      await navigate("Session");
      await navigate("Profiles");

      step = "preview a grayscale palette, save it, and reopen the persisted values";
      await clickButton("Preview Monochrome palette", "profile.appearance.preset.monochrome");
      const monochrome = peer.resolveDraft(childProfileId);
      assert.equal(monochrome.sections.appearance.values["theme"], "dark");
      assert.equal(monochrome.sections.appearance.values["contrast"], "high");
      const monochromeColors = monochrome.sections.appearance.values["colors"];
      assert.ok(record(monochromeColors));
      // Every role must be supplied locally by the preset, not inherited gray values.
      assert.deepEqual(Object.keys(monochromeColors).toSorted(), [
        "border",
        "canvas",
        "coral",
        "indigo",
        "ink",
        "mist",
        "muted",
        "raised",
        "surface",
      ]);
      assert.equal(Object.entries(monochromeColors).length, 9, "nine monochrome roles");
      for (const [role, color] of Object.entries(monochromeColors)) {
        assert.equal(
          monochrome.sections.appearance.provenance[`/colors/${role}`]?.profileId,
          childProfileId,
          `${role} must be supplied by the child preset`,
        );
        assert.match(color as string, /^#([\da-f]{2})\1\1$/iu);
      }
      await navigate("Session");
      // The Monochrome preset also turns high contrast on.
      assertSelectedNavigation(renderer, "Session", {
        ...presentationPalette("mono"),
        contrast: "high",
      });
      await navigate("Profiles");

      fullBarrier.holdNext("client.profile.save", childProfileId);
      const save = renderer.user.clickTarget(
        renderer.screen.getByRole("button", {
          name: "Save ALL profile changes",
        }),
      );
      await fullBarrier.waitUntilHeld();
      fullBarrier.release();
      const saved = await save;
      assert.ok(saved.ok);
      assert.equal(baseCommandId(saved.value.command?.commandId), "profile.save");
      assert.ok(saved.value.pointer?.activated);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Saved/u);
      assert.equal(peer.hasUnsavedChanges(childProfileId), false);
      const savedChild = peer.listProfiles().find(({ id }) => id === childProfileId);
      assert.ok(savedChild);
      savedChildRevision = savedChild.revision;
      assert.match(savedChildRevision, /^saved:/u);
      await stop();

      step = "reopen in Minimal with native monochrome and ASCII capability constraints";
      const restricted = {
        ascii: true,
        colorDepth: "monochrome",
        colorScheme: "dark",
        noColor: true,
      } as const;
      await start("minimal", { columns: 40, rows: 24 }, restricted, true);
      if (
        !renderer ||
        !readiness ||
        !workspace ||
        !barrier ||
        !peer ||
        !childProfileId ||
        !savedChildRevision
      )
        throw new Error("minimal native preset reopen is unavailable");
      const minimalBarrier = barrier;
      await navigate("Profiles");
      await minimalBarrier.waitUntilHeld();
      assert.equal(workspace.session.snapshot?.profile.id, childProfileId);
      minimalBarrier.release();
      await readiness.wait(childProfileId);
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Profile: Preset child/u);
      const reopened = peer.resolveDraft(childProfileId);
      assert.equal(reopened.sections.appearance.values["theme"], "dark");
      assert.equal(reopened.sections.appearance.values["contrast"], "high");
      assert.equal(
        (reopened.sections.appearance.values["colors"] as Record<string, unknown>)["canvas"],
        `#${presentationPalette("mono").canvas.slice("truecolor:".length)}`,
      );
      const savedProfile = peer.listProfiles().find(({ id }) => id === childProfileId);
      assert.ok(savedProfile);
      assert.equal(savedProfile.revision, savedChildRevision);
      assert.equal(reopened.sections.appearance.provenance["/colors/canvas"]?.kind, "draft");
      assert.equal(
        reopened.sections.appearance.provenance["/colors/canvas"]?.profileId,
        childProfileId,
      );
      assert.equal(reopened.sections.appearance.provenance["/colors/canvas"]?.state, "value");
      assert.equal(peer.hasUnsavedChanges(childProfileId), false);

      await clickButton("Edit optional appearance", "profile.appearance.optional.toggle");
      await clickButton("Optional appearance modes", "profile.appearance.optional.modes");
      const asciiSwitch = renderer.screen.getByRole("switch", {
        name: "ASCII text",
      });
      const asciiToggle = await renderer.user.clickTarget(asciiSwitch);
      assert.ok(asciiToggle.ok);
      assert.equal(
        baseCommandId(asciiToggle.value.command?.commandId),
        "profile.appearance.text-display.toggle",
      );
      assert.ok(asciiToggle.value.pointer?.activated);
      assert.ok((await renderer.user.idle()).ok);
      await navigate("Session");
      renderer.screen.getByRole("textbox", { name: "Message input" });
      assert.equal(renderer.output.rendered.styleEnvironment.ascii, true);
      assert.equal(renderer.output.rendered.styleEnvironment.colorDepth, "monochrome");
      assert.equal(renderer.output.rendered.styleEnvironment.noColor, true);
      assert.doesNotMatch(
        renderer.screen.captureText(),
        /(?:truecolor (?:supported|available)|Unicode (?:supported|available))/iu,
      );
      await navigate("Profiles");
      assertVisibleBounds(renderer, "button", "Save ALL profile changes", 40, 24);
      assertVisibleBounds(renderer, "button", "Discard ALL profile changes", 40, 24);
      // Presets are color choices: compact editors show them on the Colors tab.
      await clickButton("Optional appearance colors", "profile.appearance.optional.colors");
      assertVisibleBounds(renderer, "button", "Preview Monochrome palette", 40, 24);
      await clickButton("Discard ALL profile changes", "profile.discard");
      assert.equal(peer.hasUnsavedChanges(childProfileId), false);
    } catch (cause) {
      throw new Error(`${step}: ${cause instanceof Error ? cause.message : String(cause)}`, {
        cause,
      });
    } finally {
      await stop();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
