import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithTransfer as RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import {
  prepareFullPresentation,
  prepareMinimalPresentation,
  selectPresentation,
  type PresentationMode,
} from "../presentation/select.ts";
import { FULL_PALETTE } from "../presentation/full.tsx";
import { baseCommandId } from "../../../../tests/helpers/action-spy.ts";

// Setting ink equal to the Full action fill exercises the low-contrast text fallback.
const CORAL_HEX = `#${FULL_PALETTE.coral.slice("truecolor:".length)}`;
await prepareFullPresentation();
await prepareReactSurfaces();

await prepareMinimalPresentation();

function createProfileLoadReadiness(peer: RemoteProfilePeer) {
  const loaded = new Set<string>();
  const failures = new Map<string, unknown>();
  const loadStates = new Map<string, "started" | "resolved" | "rejected">();
  const waiters = new Map<
    string,
    Array<{ readonly resolve: () => void; readonly reject: (cause: unknown) => void }>
  >();
  const saveWaiters = new Map<
    string,
    Array<{ readonly resolve: () => void; readonly reject: (cause: unknown) => void }>
  >();

  function waitForProfileDraft(profileId: string): Promise<void> {
    if (loaded.has(profileId)) return Promise.resolve();
    if (failures.has(profileId)) return Promise.reject(failures.get(profileId));
    return new Promise<void>((resolve, reject) => {
      const pending = waiters.get(profileId) ?? [];
      pending.push({ resolve, reject });
      waiters.set(profileId, pending);
    });
  }

  const editorPeer: RemoteProfilePeer = {
    ...peer,
    async openProfileEditor(profileId, expectedGuard) {
      loadStates.set(profileId, "started");
      try {
        const result = await peer.openProfileEditor(profileId, expectedGuard);
        loadStates.set(profileId, "resolved");
        loaded.add(profileId);
        failures.delete(profileId);
        for (const waiter of waiters.get(profileId) ?? []) waiter.resolve();
        waiters.delete(profileId);
        return result;
      } catch (cause) {
        loadStates.set(profileId, "rejected");
        failures.set(profileId, cause);
        for (const waiter of waiters.get(profileId) ?? []) waiter.reject(cause);
        waiters.delete(profileId);
        throw cause;
      }
    },
    async saveProfileEditor(profileId, expectedGuard) {
      try {
        const result = await peer.saveProfileEditor(profileId, expectedGuard);
        const pending = saveWaiters.get(profileId) ?? [];
        if ("result" in result && result.result.status === "saved") {
          for (const waiter of pending) waiter.resolve();
        } else {
          const cause = new Error(`profile save failed: ${JSON.stringify(result)}`);
          for (const waiter of pending) waiter.reject(cause);
        }
        saveWaiters.delete(profileId);
        return result;
      } catch (cause) {
        for (const waiter of saveWaiters.get(profileId) ?? []) waiter.reject(cause);
        saveWaiters.delete(profileId);
        throw cause;
      }
    },
  };

  return {
    editorPeer,
    waitForProfileDraft,
    pendingProfileIds: () => [...waiters.keys()],
    profileLoadStates: () => [...loadStates.entries()],
    pendingProfileSaves: () => [...saveWaiters.keys()],
    expectNextProfileSave(profileId: string): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        const pending = saveWaiters.get(profileId) ?? [];
        pending.push({ resolve, reject });
        saveWaiters.set(profileId, pending);
      });
    },
    expectNextProfileDraft(profileId: string): Promise<void> {
      loaded.delete(profileId);
      failures.delete(profileId);
      return waitForProfileDraft(profileId);
    },
  };
}

function renderedPairs(renderer: ReturnType<typeof testRender>) {
  const pairs = new Map<
    string,
    {
      readonly background: string | undefined;
      readonly foreground: string | undefined;
      count: number;
      readonly sampleRows: number[];
    }
  >();
  for (const span of renderer.frame.spans) {
    const style = renderer.frame.styles.find(({ id }) => id === span.styleId);
    if (!style) continue;
    const key = JSON.stringify([style.background, style.foreground]);
    const pair = pairs.get(key);
    if (pair) {
      pair.count++;
      if (pair.sampleRows.length < 3 && !pair.sampleRows.includes(span.row))
        pair.sampleRows.push(span.row);
    } else {
      pairs.set(key, {
        background: style.background,
        foreground: style.foreground,
        count: 1,
        sampleRows: [span.row],
      });
    }
  }
  return [...pairs.values()].slice(0, 32);
}

function assertPaintPair(
  renderer: ReturnType<typeof testRender>,
  background: string,
  foreground: string,
): void {
  const pairs = renderedPairs(renderer);
  assert.ok(
    pairs.some((style) => style.background === background && style.foreground === foreground),
    `missing rendered ${foreground} text on ${background}:\n${renderer.screen.captureText()}\nstyle pairs: ${JSON.stringify(pairs)}`,
  );
}

async function pressEnterOnSwitch(
  renderer: ReturnType<typeof testRender>,
  name: string,
  commandId: string,
): Promise<void> {
  const target = renderer.screen.getByRole("switch", { name });
  assert.ok(target.nodeId);
  for (
    let attempts = 0;
    attempts < 48 && renderer.screen.queryFocused() !== target.nodeId;
    attempts++
  ) {
    assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    assert.ok((await renderer.user.idle()).ok);
  }
  assert.equal(renderer.screen.queryFocused(), target.nodeId);
  const result = await renderer.user.keyboard({ key: "Enter" });
  assert.ok(result.ok);
  assert.equal(baseCommandId(result.value.command?.commandId), commandId);
  assert.ok(result.value.keyboard?.handled);
  assert.ok((await renderer.user.idle()).ok);
}

void test(
  "optional appearance controls preview save and reopen in both presentations",
  { timeout: 160_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-appearance-settings-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });

    let application: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let peer: RemoteProfilePeer | undefined;
    let readiness: ReturnType<typeof createProfileLoadReadiness> | undefined;
    let initialProfileId: string | undefined;
    let workspace: ReturnType<typeof createClientWorkspace> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    let sourceId: string | undefined;
    let childId: string | undefined;
    let unrelatedId: string | undefined;
    let step = "initialize";
    const diagnosticStartedAt = process.hrtime.bigint();
    const reportTimeoutBoundary = (): void => {
      const profileLabels = (profileId: string): readonly string[] => {
        const labels = [
          ...(profileId === initialProfileId ? ["initial"] : []),
          ...(profileId === sourceId ? ["source"] : []),
          ...(profileId === childId ? ["child"] : []),
          ...(profileId === unrelatedId ? ["unrelated"] : []),
        ];
        return labels.length > 0 ? labels : ["other"];
      };
      const pending = new Set(readiness?.pendingProfileIds() ?? []);
      context.diagnostic(
        JSON.stringify({
          event: "test-abort-boundary",
          step,
          elapsedMs: Number(process.hrtime.bigint() - diagnosticStartedAt) / 1_000_000,
          viewport: renderer
            ? { columns: renderer.frame.columns, rows: renderer.frame.rows }
            : null,
          profileLoads: (readiness?.profileLoadStates() ?? []).map(([profileId, state]) => ({
            labels: profileLabels(profileId),
            state,
            awaiting: pending.has(profileId),
          })),
          pendingProfileSaves: (readiness?.pendingProfileSaves() ?? []).map(profileLabels),
        }),
      );
    };
    context.signal.addEventListener("abort", reportTimeoutBoundary, { once: true });
    context.after(() => context.signal.removeEventListener("abort", reportTimeoutBoundary));

    async function start(
      mode: PresentationMode,
      viewport: { columns: number; rows: number },
      seedProfiles = false,
    ): Promise<void> {
      application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
      connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      if (!connection) throw new Error("runtime connection is unavailable");
      const activeConnection = connection;
      const activePeer = createRemoteProfilePeer(activeConnection);
      peer = activePeer;
      if (seedProfiles) await prepareProfiles();
      const initial = await activePeer.openWorkspace();
      initialProfileId = initial.runtime.profile.id;
      const activeReadiness = createProfileLoadReadiness(activePeer);
      readiness = activeReadiness;
      const activeWorkspace = createClientWorkspace({
        initialSnapshotFrame: initial.snapshotFrame,
        initialSnapshot: initial.runtime,
        profilePeer: activeReadiness.editorPeer,
        requestResync: (reason) => {
          throw new Error(`unexpected runtime resynchronization: ${reason}`);
        },
        sendFrame: async (frame) => {
          const response = parseRpcEnvelope(await activeConnection.sendFrame(frame));
          if (response.kind !== "response") throw new Error("runtime omitted response");
          if ("error" in response) throw new Error(response.error.message);
          return;
        },
        presentationMode: mode,
        presentation: selectPresentation(mode),
      });
      workspace = activeWorkspace;
      renderer = renderNode(createElement(activeWorkspace.Frame), {
        viewport,
        actions: activeWorkspace.actions,
      });
      assert.equal(renderer.native.acknowledgement.accepted, true);
    }

    async function stop(): Promise<void> {
      if (renderer) {
        assert.equal(renderer.dispose().ok, true);
        renderer = undefined;
      }
      workspace = undefined;
      await connection?.close();
      connection = undefined;
      if (application) {
        await application.waitForActiveDispatches();
        await application.close();
        application = undefined;
      }
    }

    async function createProfile(name: string): Promise<string> {
      if (!peer) throw new Error("profile peer is unavailable");
      const result = await peer.createProfile(name);
      if (result.status !== "created") throw new Error(`profile creation failed: ${result.status}`);
      return result.profile.id;
    }

    async function settleDraft(): Promise<void> {
      if (!renderer || !workspace) throw new Error("workspace renderer is unavailable");
      const view = renderer;
      await waitForNativeWorkspace(
        workspace,
        renderer,
        () => !/Updating whole profile draft/u.test(view.screen.captureText()),
        "whole-profile draft settlement",
      );
      assert.ok((await renderer.user.idle()).ok);
    }

    async function clickButton(name: string, commandId: string): Promise<void> {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const target = renderer.screen.getByRole("button", { name });
      assert.equal(target.node?.state.disabled, false, `${name} is disabled`);
      const result = await renderer.user.clickTarget(target);
      assert.ok(result.ok, `${name} could not be activated: ${renderer.screen.captureText()}`);
      assert.equal(baseCommandId(result.value.command?.commandId), commandId);
      assert.equal(result.value.pointer?.activated, true);
      assert.ok((await renderer.user.idle()).ok);
      await settleDraft();
    }

    async function clickSwitch(name: string, commandId: string): Promise<void> {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const target = renderer.screen.getByRole("switch", { name });
      assert.equal(target.node?.state.disabled, false, `${name} is disabled`);
      const result = await renderer.user.clickTarget(target);
      assert.ok(result.ok, `${name} could not be toggled: ${renderer.screen.captureText()}`);
      assert.equal(baseCommandId(result.value.command?.commandId), commandId);
      assert.equal(result.value.pointer?.activated, true);
      assert.ok((await renderer.user.idle()).ok);
      await settleDraft();
    }

    async function fillTextbox(name: string, value: string): Promise<void> {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const target = await renderer.screen.waitFor(() => {
        const input = renderer?.screen.queryByRole("textbox", { name });
        return input?.node?.state.disabled === false ? input : null;
      });
      assert.ok(target, `${name} is unavailable: ${renderer.screen.captureText()}`);
      assert.ok((await renderer.user.clickTarget(target)).ok);
      assert.ok((await renderer.user.fill(value)).ok);
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(renderer.screen.getByRole("textbox", { name }).node?.value, value);
      await settleDraft();
    }

    function assertReachable(
      role: "button" | "textbox" | "switch",
      name: string,
      columns: number,
      rows: number,
    ): void {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const bounds = renderer.screen.getByRole(role, { name }).node?.bounds;
      assert.ok(bounds, `${name} has no native bounds`);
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

    // Small viewports clip the settings sections and clipped controls leave the focus order,
    // so a keyboard user Tabs to the settings viewport and pages it.
    async function revealSetting(role: "button" | "textbox" | "switch", name: string) {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const view = renderer;
      const viewportNode = view.screen.getByRole("region", { name: "Profile settings viewport" });
      const area = viewportNode.node?.bounds;
      assert.ok(area, "settings viewport has no bounds");
      const visible = () => {
        const bounds = view.screen.queryByRole(role, { name })?.node?.bounds;
        return (
          !!bounds && bounds.row >= area.row && bounds.row + bounds.height <= area.row + area.height
        );
      };
      assert.equal(visible(), false, `${name} is already visible; nothing to reveal`);
      for (
        let attempt = 0;
        attempt < 80 && view.screen.queryFocused() !== viewportNode.nodeId;
        attempt++
      )
        assert.ok((await view.user.keyboard({ key: "Tab" })).ok);
      view.screen.assertFocus(viewportNode.nodeId);
      for (let attempt = 0; attempt < 12 && !visible(); attempt++) {
        assert.ok((await view.user.keyboard({ key: "PageDown" })).ok);
        assert.ok((await view.user.idle()).ok);
      }
      assert.ok(
        visible(),
        `${name} stays outside the settings viewport\n${view.screen.captureText()}`,
      );
    }

    function toolbarGap(leftName: string, rightName: string): number {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      const left = renderer.screen.getByRole("button", { name: leftName }).node?.bounds;
      const right = renderer.screen.getByRole("button", { name: rightName }).node?.bounds;
      assert.ok(left && right, "workspace toolbar buttons have no bounds");
      return right.column - left.column - left.width;
    }

    async function openProfiles(): Promise<void> {
      if (!renderer || !readiness || !initialProfileId)
        throw new Error("profile load gate is unavailable");
      await clickButton("Profiles", "workspace.profiles");
      await readiness.waitForProfileDraft(initialProfileId);
      await settleDraft();
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(/Appearance: (light|dark)/u);
    }

    async function selectProfile(profileId: string, label: string): Promise<void> {
      if (!renderer || !readiness || !peer || !workspace)
        throw new Error("profile selector is unavailable");
      if (workspace.session.snapshot?.profile.id === profileId) {
        await readiness.waitForProfileDraft(profileId);
        await settleDraft();
        assert.ok((await renderer.user.idle()).ok);
        await renderer.screen.waitForText(new RegExp(`Profile: ${label}`, "u"));
        return;
      }
      await clickButton("Saved profiles", "profile.select.open");
      const option = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("option", { name: label }) ?? null,
      );
      assert.ok(option, `${label} is missing from the saved profile selector`);
      const loaded = readiness.expectNextProfileDraft(profileId);
      const result = await renderer.user.clickTarget(option);
      if (!result.ok) {
        const bounds = option.node?.bounds;
        const clickedAt = bounds
          ? {
              column: bounds.column + Math.floor(bounds.width / 2),
              row: bounds.row + Math.floor(bounds.height / 2),
            }
          : undefined;
        const coversClick = (rect: {
          readonly column: number;
          readonly row: number;
          readonly width: number;
          readonly height: number;
        }): boolean =>
          clickedAt !== undefined &&
          clickedAt.column >= rect.column &&
          clickedAt.column < rect.column + rect.width &&
          clickedAt.row >= rect.row &&
          clickedAt.row < rect.row + rect.height;
        const renderedHitRegions = renderer.output.rendered.hitRegions
          .filter(({ rect }) => coversClick(rect))
          .slice(0, 8)
          .map(
            ({ ownerId, targetId, rect, clipRect, layer, visible, pointerEvents, disabled }) => ({
              ownerId: ownerId.toString(),
              targetId: targetId.toString(),
              rect,
              clipRect,
              layer,
              visible,
              pointerEvents,
              disabled,
            }),
          );
        const nativeGeometry = renderer.native.applied.geometry ?? renderer.native.geometry;
        const nativeHitRegions = (nativeGeometry?.hitRegions ?? [])
          .filter(({ rect }) => coversClick(rect))
          .slice(0, 8)
          .map(({ owner, target, rect, clipRect, visible, pointerEvents, disabled }) => ({
            owner,
            target,
            rect,
            clipRect,
            visible,
            pointerEvents,
            disabled,
          }));
        context.diagnostic(
          JSON.stringify({
            step: "select saved profile option",
            error: { code: result.error.code, message: result.error.cause?.message ?? null },
            viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
            clickedAt,
            target: {
              nodeId: option.nodeId,
              role: option.role,
              name: option.name,
              state: option.node?.state ?? null,
              actions: option.node?.actions ?? [],
              bounds,
            },
            renderedHitRegions,
            nativeHitRegions,
          }),
        );
        throw new Error(`${label} could not be selected (${result.error.code})`);
      }
      assert.equal(
        baseCommandId(result.value.command?.commandId),
        peer.profileCommandId(profileId),
      );
      assert.equal(result.value.pointer?.activated, true);
      await loaded;
      assert.ok((await renderer.user.idle()).ok);
      await renderer.screen.waitForText(new RegExp(`Profile: ${label}`, "u"));
    }

    async function selectColorRole(role: string): Promise<void> {
      if (!renderer) throw new Error("workspace renderer is unavailable");
      await clickButton("Appearance color role", "profile.appearance.color-role.open");
      const option = await renderer.screen.waitFor(
        () => renderer?.screen.queryByRole("option", { name: role }) ?? null,
      );
      assert.ok(option, `appearance color role ${role} is unavailable`);
      const result = await renderer.user.clickTarget(option);
      assert.ok(result.ok, `${role} could not be selected: ${renderer.screen.captureText()}`);
      assert.equal(
        baseCommandId(result.value.command?.commandId),
        `profile.appearance.color-role.${role}`,
      );
      assert.equal(result.value.pointer?.activated, true);
      assert.ok((await renderer.user.idle()).ok);
    }

    async function prepareProfiles(): Promise<void> {
      if (!peer) throw new Error("profile peer is unavailable");
      sourceId = await createProfile("Appearance source");
      await peer.setAppearanceTheme(sourceId, "dark");
      await peer.setAppearanceSettings(sourceId, {
        updates: {
          colors: { canvas: "#ffffff", ink: "#334455", muted: "#a8b9c7" },
          contrast: "high",
          spacing: "compact",
          textDisplay: "ascii",
        },
      });
      assert.equal((await peer.saveDraft(sourceId)).status, "saved");

      childId = await createProfile("Appearance child");
      assert.equal((await peer.setAppearanceFollowSource(childId, sourceId)).status, "updated");
      await peer.setAppearanceSettings(childId, { updates: { colors: { muted: "#465768" } } });
      assert.equal((await peer.saveDraft(childId)).status, "saved");

      unrelatedId = await createProfile("Unrelated");
      assert.ok(peer.listProfiles().some(({ id }) => id === unrelatedId));
    }

    try {
      step = "prepare saved parent and isolated profiles";
      await start("full", { columns: 100, rows: 32 }, true);
      await openProfiles();
      if (!sourceId || !childId || !unrelatedId || !peer || !renderer || !readiness || !workspace)
        throw new Error("appearance test fixture is incomplete");

      step = "open the compact optional appearance controls in Full";
      await selectProfile(childId, "Appearance child");
      await clickButton("Edit optional appearance", "profile.appearance.optional.toggle");
      assertReachable("textbox", "Appearance color", 100, 32);
      assertReachable("button", "Preview appearance color", 100, 32);
      assertReachable("button", "Save ALL profile changes", 100, 32);
      assert.match(renderer.screen.captureText(), />Profiles/u);

      step = "reject malformed color input without changing the inherited draft";
      await selectColorRole("ink");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        "#334455",
      );
      await fillTextbox("Appearance color", "#zzzzzz");
      assert.match(renderer.screen.captureText(), /Invalid color; use exactly #rrggbb/u);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Preview appearance color" }).node?.state
          .disabled,
        true,
      );
      if (!connection) throw new Error("runtime connection is unavailable");
      const malformed = parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest("client.profile.appearance.settings.set", "malformed-appearance", {
            profileId: childId,
            updates: { colors: { ink: "not-a-color" } },
          }),
        ),
      );
      assert.equal(malformed.kind, "response");
      if (malformed.kind !== "response" || !("error" in malformed))
        throw new Error("runtime accepted malformed optional appearance settings");
      assert.equal(malformed.error.code, -32602);
      assert.equal(
        peer.resolveDraft(childId).sections.appearance.values["colors"] &&
          (
            peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<
              string,
              unknown
            >
          )["ink"],
        "#334455",
      );

      step = "keep another role's typed color across a preview";
      await selectColorRole("canvas");
      await fillTextbox("Appearance color", "#112233");
      await selectColorRole("ink");

      step = "preview a valid color and show its low-contrast warning";
      await fillTextbox("Appearance color", CORAL_HEX);
      assert.match(renderer.screen.captureText(), /Low contrast .*for ink/u);
      await clickButton("Preview appearance color", "profile.appearance.color.preview");
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["ink"],
        CORAL_HEX,
      );
      assert.equal(
        peer.resolveDraft(childId).sections.appearance.provenance["/colors/ink"]?.profileId,
        childId,
      );
      assert.equal(
        (
          peer.resolveDraft(sourceId).sections.appearance.values["colors"] as Record<
            string,
            unknown
          >
        )["ink"],
        "#334455",
      );
      await selectColorRole("canvas");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        "#112233",
        "the canvas input typed before the ink preview survives it",
      );
      await selectColorRole("ink");
      await clickButton("Session", "workspace.session");
      assertPaintPair(renderer, FULL_PALETTE.coral, "truecolor:000000");
      await clickButton("Profiles", "workspace.profiles");

      step = "verify contrast mode changes painted cells through keyboard input";
      await clickButton("Optional appearance modes", "profile.appearance.optional.modes");
      assertReachable("switch", "High contrast", 100, 32);
      assertReachable("switch", "Compact spacing", 100, 32);
      assertReachable("switch", "ASCII text", 100, 32);
      const contrastSwitch = renderer.screen.getByRole("switch", { name: "High contrast" });
      const disabledContrast = await renderer.user.clickTarget(contrastSwitch);
      assert.ok(disabledContrast.ok);
      assert.equal(
        baseCommandId(disabledContrast.value.command?.commandId),
        "profile.appearance.contrast.toggle",
      );
      assert.ok(disabledContrast.value.pointer?.activated);
      assert.ok((await renderer.user.idle()).ok);
      await clickButton("Session", "workspace.session");
      assertPaintPair(renderer, FULL_PALETTE.coral, FULL_PALETTE.coral);
      await clickButton("Profiles", "workspace.profiles");
      await pressEnterOnSwitch(renderer, "High contrast", "profile.appearance.contrast.toggle");
      await clickButton("Session", "workspace.session");
      assertPaintPair(renderer, FULL_PALETTE.coral, "truecolor:000000");
      await clickButton("Profiles", "workspace.profiles");
      await clickButton("Optional appearance colors", "profile.appearance.optional.colors");

      step = "switch profiles without leaking the unsaved appearance preview";
      await selectProfile(unrelatedId, "Unrelated");
      assert.equal(peer.resolveDraft(unrelatedId).sections.appearance.values["colors"], undefined);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        "",
      );
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["ink"],
        CORAL_HEX,
      );
      await selectProfile(childId, "Appearance child");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        CORAL_HEX,
      );
      const savedPreview = readiness.expectNextProfileSave(childId);
      await clickButton("Save ALL profile changes", "profile.save");
      await savedPreview;
      assert.equal(peer.hasUnsavedChanges(childId), false);
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["ink"],
        CORAL_HEX,
      );

      step = "reopen the saved profile in Minimal at 40x24";
      await stop();
      await start("minimal", { columns: 40, rows: 24 });
      await openProfiles();
      assert.ok(peer && renderer && readiness);
      await selectProfile(childId, "Appearance child");
      await clickButton("Session", "workspace.session");
      assertPaintPair(renderer, FULL_PALETTE.coral, "truecolor:000000");
      await clickButton("Profiles", "workspace.profiles");
      await clickButton("Edit optional appearance", "profile.appearance.optional.toggle");
      await selectColorRole("ink");
      assertReachable("textbox", "Appearance color", 40, 24);
      assertReachable("button", "Preview appearance color", 40, 24);
      assertReachable("button", "Save ALL profile changes", 40, 24);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        CORAL_HEX,
      );
      assert.match(renderer.screen.captureText(), />Profiles/u);
      await clickButton("Session", "workspace.session");
      assertPaintPair(renderer, FULL_PALETTE.coral, "truecolor:000000");
      await clickButton("Profiles", "workspace.profiles");

      step = "verify compact spacing changes Minimal control geometry";
      await clickButton("Optional appearance modes", "profile.appearance.optional.modes");
      assertReachable("switch", "High contrast", 40, 24);
      assertReachable("switch", "Compact spacing", 40, 24);
      await revealSetting("switch", "ASCII text");
      assertReachable("switch", "ASCII text", 40, 24);
      assertReachable("button", "Stop", 40, 24);
      assert.equal(toolbarGap("Session", "Profiles"), 0);
      await clickSwitch("Compact spacing", "profile.appearance.spacing.toggle");
      assert.equal(toolbarGap("Session", "Profiles"), 1);
      assertReachable("button", "Stop", 40, 24);
      const stopBounds = renderer.screen.getByRole("button", { name: "Stop" }).node?.bounds;
      assert.ok(stopBounds);
      const stopRows = renderer.screen.captureText().split("\n");
      const visibleStopText = stopRows
        .slice(stopBounds.row, stopBounds.row + stopBounds.height)
        .map((row) => row.slice(stopBounds.column, stopBounds.column + stopBounds.width))
        .join("");
      assert.ok(
        visibleStopText.includes("Stop"),
        `Stop label is clipped: ${renderer.screen.captureText()}`,
      );
      await clickSwitch("Compact spacing", "profile.appearance.spacing.toggle");
      assert.equal(toolbarGap("Session", "Profiles"), 0);

      step = "discard a later preview and reveal the inherited color only when reset";
      await clickButton("Optional appearance colors", "profile.appearance.optional.colors");
      await fillTextbox("Appearance color", "#000000");
      await clickButton("Preview appearance color", "profile.appearance.color.preview");
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["ink"],
        "#000000",
      );
      await clickButton("Discard ALL profile changes", "profile.discard");
      await renderer.screen.waitForText(/Discarded ALL profile changes/u);
      const reload = readiness.expectNextProfileDraft(childId);
      await clickButton("Open profile editor", "profile.editor.open");
      await reload;
      await settleDraft();
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Appearance color" }).node?.value,
        CORAL_HEX,
      );
      assert.equal(peer.hasUnsavedChanges(childId), false);

      await clickButton("Reset appearance color override", "profile.appearance.color.reset");
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["ink"],
        "#334455",
      );
      assert.equal(
        peer.resolveDraft(childId).sections.appearance.provenance["/colors/ink"]?.profileId,
        sourceId,
      );
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["muted"],
        "#465768",
      );
      assert.equal(
        peer.resolveDraft(childId).sections.appearance.provenance["/colors/muted"]?.profileId,
        childId,
      );
      const savedReset = readiness.expectNextProfileSave(childId);
      await clickButton("Save ALL profile changes", "profile.save");
      await savedReset;
      assert.equal(peer.hasUnsavedChanges(childId), false);
      assert.equal(
        (
          peer.resolveDraft(childId).sections.appearance.values["colors"] as Record<string, unknown>
        )["ink"],
        "#334455",
      );
      assert.equal(
        peer.resolveDraft(childId).sections.appearance.provenance["/colors/ink"]?.profileId,
        sourceId,
      );
    } catch (cause) {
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
