import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  baseCommandId,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";

import { borrowRoot } from "../../../../tests/helpers/react-view.ts";
import {
  enterNativeWorkspace,
  waitForNativeWorkspace,
} from "../../../../tests/helpers/native-workspace.ts";
import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithTransfer as RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { createProfileEditor } from "./editor.tsx";
import { runPrivateNativeApplication } from "../main.tsx";
await prepareReactSurfaces();

/** The Settings shell (100+ columns) shows one section at a time; the section owning control `name`. */
function sectionOf(name: string): string | undefined {
  if (/^(New profile name|Create profile|Save as copy)$/u.test(name)) return "profiles";
  if (/instructions/iu.test(name) || name === "Open profile editor") return "general";
  return undefined;
}

void test(
  "profile instructions edit inherit save and reopen",
  // Covers native editing across a full runtime restart as well as compact layout.
  { timeout: 100_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-instructions-native-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let application: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let peer: RemoteProfilePeer | undefined;
    let editor: ReturnType<typeof createProfileEditor> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    let registry: ReturnType<typeof renderViewSpied>["registry"] | undefined;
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

    async function settleDraft(): Promise<void> {
      if (!renderer || !editor) throw new Error("native profile editor is not rendered");
      const view = renderer;
      await waitForNativeWorkspace(
        editor.source,
        renderer,
        () => !/Updating whole profile draft/u.test(view.screen.captureText()),
        "whole-profile draft settlement",
      );
      assert.ok((await renderer.user.idle()).ok);
    }

    async function reopenEditor(): Promise<void> {
      await clickButton("Open profile editor", "profile.editor.open");
      if (!renderer || !editor) throw new Error("native profile editor is not rendered");
      const view = renderer;
      await waitForNativeWorkspace(
        editor.source,
        renderer,
        () => /Save ALL profile changes to publish/u.test(view.screen.captureText()),
        "whole-profile editor reopening",
      );
    }

    function nativeInputEvidence(
      name: string,
      clickedAt?: { readonly column: number; readonly row: number },
    ) {
      if (!renderer) throw new Error("native profile editor is not rendered");
      const target = renderer.screen.queryByRole("textbox", { name });
      const targetId = target?.nodeId ?? null;
      const layout = renderer.output.rendered.layout;
      const placement =
        targetId === null ? undefined : layout.placements.find(({ id }) => id === targetId);
      const ancestors = [];
      let ownerId = placement?.ownerId ?? null;
      for (let depth = 0; ownerId !== null && depth < 8; depth++) {
        const ancestor = layout.placements.find(({ id }) => id === ownerId);
        if (!ancestor) break;
        ancestors.push(ancestor);
        ownerId = ancestor.ownerId;
      }
      const ids = new Set([targetId, ...ancestors.map(({ id }) => id)]);
      const geometry = renderer.native.applied.geometry ?? renderer.native.geometry;
      const nativePlacement =
        targetId === null ? undefined : geometry?.placements.find(({ node }) => node === targetId);
      const coversClick = (
        rect:
          | {
              readonly column: number;
              readonly row: number;
              readonly width: number;
              readonly height: number;
            }
          | null
          | undefined,
      ): boolean =>
        clickedAt !== undefined &&
        rect !== undefined &&
        rect !== null &&
        clickedAt.column >= rect.column &&
        clickedAt.column < rect.column + rect.width &&
        clickedAt.row >= rect.row &&
        clickedAt.row < rect.row + rect.height;
      const renderedHitRegions = clickedAt
        ? renderer.output.rendered.hitRegions
            .filter(({ rect }) => coversClick(rect))
            .slice(0, 8)
            .map(
              ({
                ownerId: hitOwnerId,
                targetId: hitTargetId,
                rect,
                clipRect,
                ownerSpan,
                scrollOffset,
                layer,
                visible,
                pointerEvents,
                disabled,
              }) => ({
                ownerId: hitOwnerId.toString(),
                targetId: hitTargetId.toString(),
                rect,
                clipRect,
                ownerSpan,
                scrollOffset,
                layer,
                visible,
                pointerEvents,
                disabled,
              }),
            )
        : [];
      const nativeHitRegions = clickedAt
        ? (geometry?.hitRegions ?? [])
            .filter(({ rect }) => coversClick(rect))
            .slice(0, 8)
            .map(
              ({
                owner: nativeOwner,
                target: nativeTarget,
                rect,
                clipRect,
                ownerSpan,
                visible,
                pointerEvents,
                disabled,
              }) => ({
                owner: nativeOwner,
                target: nativeTarget,
                rect,
                clipRect,
                ownerSpan,
                visible,
                pointerEvents,
                disabled,
              }),
            )
        : [];
      return {
        viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
        frame: renderer.screen.captureText().split("\n").slice(0, renderer.frame.rows).join("\n"),
        target: target
          ? {
              nodeId: target.nodeId,
              role: target.role,
              name: target.name,
              state: target.node?.state ?? null,
              actions: target.node?.actions ?? [],
              bounds: target.node?.bounds ?? null,
            }
          : null,
        placement: placement ?? null,
        nativePlacement: nativePlacement ?? null,
        ancestors,
        clickedAt: clickedAt ?? null,
        renderedHitRegions,
        nativeHitRegions,
        layoutDiagnostics: layout.diagnostics.filter(({ nodeId }) => ids.has(nodeId)),
        layoutViewport: layout.viewport,
        activeConditions: layout.activeConditions,
        nativeAcknowledgement: renderer.native.acknowledgement,
      };
    }

    function assertReachable(
      role: "button" | "textbox",
      name: string,
      columns: number,
      rows: number,
    ): void {
      if (!renderer) throw new Error("native profile editor is not rendered");
      const target = renderer.screen.getByRole(role, { name });
      const bounds = target.node?.bounds;
      const evidence =
        role === "textbox"
          ? nativeInputEvidence(name)
          : {
              viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
              frame: renderer.screen
                .captureText()
                .split("\n")
                .slice(0, renderer.frame.rows)
                .join("\n"),
              target: {
                nodeId: target.nodeId,
                role: target.role,
                name: target.name,
                state: target.node?.state ?? null,
                bounds: target.node?.bounds ?? null,
              },
            };
      assert.ok(bounds, `${name} has no native bounds: ${JSON.stringify(evidence)}`);
      assert.ok(
        bounds.column >= 0 &&
          bounds.row >= 0 &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          bounds.column + bounds.width <= columns &&
          bounds.row + bounds.height <= rows,
        `${name} is outside the ${columns}x${rows} viewport: ${JSON.stringify(evidence)}`,
      );
    }

    async function createEditor(profile: {
      readonly id: string;
      readonly label: string;
    }): Promise<void> {
      if (!peer) throw new Error("private runtime profile peer is unavailable");
      const runtimePeer = peer;
      loadedProfileDrafts = new Set();
      failedProfileDraftLoads = new Map();
      profileDraftWaiters = new Map();
      const editorPeer: RemoteProfilePeer = {
        ...runtimePeer,
        async openProfileEditor(profileId, expectedGuard) {
          try {
            const loaded = await runtimePeer.openProfileEditor(profileId, expectedGuard);
            markProfileDraftLoaded(profileId);
            return loaded;
          } catch (cause) {
            markProfileDraftFailed(profileId, cause);
            throw cause;
          }
        },
      };
      editor = createProfileEditor(profile, editorPeer, () => {});
      ({ renderer, registry } = renderViewSpied(editor.source, {
        viewport: { columns: 100, rows: 50 },
      }));
      assert.equal(renderer.native.acknowledgement.accepted, true);
      const idle = await renderer.user.idle();
      if (!idle.ok)
        throw new Error(`Native profile editor did not become idle: ${JSON.stringify(idle.error)}`);
      await waitForProfileDraft(profile.id);
      assert.equal(runtimePeer.resolveDraft(profile.id).profileId, profile.id);
      await editor.source.whenIdle();
      await settleDraft();
      await showSectionOf("New profile name");
      const nameInput = renderer.screen.getByRole("textbox", { name: "New profile name" });
      const nameEvidence = nativeInputEvidence("New profile name");
      const nameNode = nameInput.node;
      const nameBounds = nameNode?.bounds;
      if (!nameNode || nameNode.state.disabled || !nameBounds)
        throw new Error(
          `New profile name is not an enabled native target: ${JSON.stringify(nameEvidence)}`,
        );
      assertReachable("textbox", "New profile name", 100, 50);
      for (const name of [
        "Create profile",
        "Save as copy",
        "Save ALL profile changes",
        "Discard ALL profile changes",
      ])
        assertReachable("button", name, 100, 50);
    }

    async function showSectionOf(name: string): Promise<void> {
      if (!renderer || !registry || renderer.frame.columns < 100) return;
      const id = sectionOf(name);
      if (!id) return;
      await mountedAction(registry, `profile.shell.nav.${id}`)();
      await renderer.user.idle();
      await editor?.source.whenIdle();
    }

    async function fillTextbox(name: string, value: string): Promise<void> {
      if (!renderer) throw new Error("native profile editor is not rendered");
      await showSectionOf(name);
      const target = renderer.screen.getByRole("textbox", { name });
      const node = target.node;
      if (!node || node.state.disabled || !node.bounds)
        throw new Error(
          `Textbox ${name} is not an enabled native target: ${JSON.stringify(nativeInputEvidence(name))}`,
        );
      const focusBefore = renderer.screen.queryFocused();
      const focused = await renderer.user.clickTarget(target);
      if (!focused.ok) {
        const { code, operation, expected, received, remedy, cause } = focused.error;
        throw new Error(
          `Native input click failed: ${JSON.stringify({
            code,
            operation,
            expected,
            received,
            remedy,
            cause,
            evidence: nativeInputEvidence(name),
            focusBefore,
            focusAfter: renderer.screen.queryFocused(),
          })}`,
        );
      }
      const clickReceipt = {
        route: focused.value.route,
        commandId: focused.value.command?.commandId ?? null,
        eventType: focused.value.event.type,
        clickedAt:
          focused.value.event.type === "mouse"
            ? {
                column: focused.value.event.column,
                row: focused.value.event.row,
              }
            : null,
        pointerActivated: focused.value.pointer?.activated ?? null,
        pointerTargetId: focused.value.pointer?.targetId?.toString() ?? null,
        pointerOwnerId: focused.value.pointer?.ownerId?.toString() ?? null,
        pointerCancelled: focused.value.pointer?.cancelled ?? null,
        pointerCaptured: focused.value.pointer?.captured ?? null,
        targetNodeId: target.nodeId,
        focusBefore,
        focusAfter: renderer.screen.queryFocused(),
      };
      const filled = await renderer.user.fill(value);
      if (!filled.ok)
        throw new Error(
          `Native input fill failed: ${JSON.stringify(
            {
              error: filled.error,
              clickReceipt,
              evidence: nativeInputEvidence(name, clickReceipt.clickedAt ?? undefined),
            },
            (_key, entry: unknown) => (typeof entry === "bigint" ? entry.toString() : entry),
          )}`,
        );
      await renderer.user.idle();
      await editor?.source.whenIdle();
      await settleDraft();
    }

    async function clickButton(name: string, commandId: string): Promise<void> {
      if (!renderer) throw new Error("native profile editor is not rendered");
      await showSectionOf(name);
      // The Settings shell has no compact section toggles: General already shows instructions.
      if (
        renderer.frame.columns >= 100 &&
        /^profile\.(instructions\.section|section\.toggle)$/u.test(commandId)
      )
        return;
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      if (!result.ok)
        throw new Error(`${result.error.code}: ${result.error.cause?.message ?? "failed"}`);
      assert.equal(baseCommandId(result.value.command?.commandId), commandId);
      assert.equal(result.value.pointer?.activated, true);
      await renderer.user.idle();
      await editor?.source.whenIdle();
      await settleDraft();
    }

    async function closeEditor(): Promise<void> {
      if (renderer) assert.equal(renderer.dispose().ok, true);
      renderer = undefined;
      editor?.dispose();
      editor = undefined;
      await connection?.close().catch(() => undefined);
      connection = undefined;
      if (application) {
        await application.waitForActiveDispatches();
        await application.close();
        application = undefined;
      }
    }

    try {
      application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
      connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      peer = createRemoteProfilePeer(connection);
      const workspace = await peer.openWorkspace();
      await createEditor({
        id: workspace.runtime.profile.id,
        label: workspace.runtime.profile.label,
      });
      await renderer?.screen.waitForText(
        /Temporary preview · Save ALL profile changes to publish/u,
      );

      await fillTextbox("New profile name", "Instruction source");
      await clickButton("Create profile", "profile.create");
      await renderer?.screen.waitForText(/Profile: Instruction source/u);
      const source = peer.listProfiles().find(({ label }) => label === "Instruction source");
      assert.ok(source);
      await waitForProfileDraft(source.id);
      await editor?.source.whenIdle();
      const sourceText = "Keep replies concise.\nPreserve the user's wording.";
      await clickButton("Show instructions controls", "profile.instructions.section");
      await fillTextbox("Profile instructions", sourceText);
      await clickButton("Save ALL profile changes", "profile.save");
      await renderer?.screen.waitForText(/\bSaved\b/u);
      assert.ok(renderer?.screen.captureText().includes(sourceText.split("\n")[0] ?? ""));
      await reopenEditor();

      await fillTextbox("New profile name", "Instruction child");
      await clickButton("Create profile", "profile.create");
      await renderer?.screen.waitForText(/Profile: Instruction child/u);
      const child = peer.listProfiles().find(({ label }) => label === "Instruction child");
      assert.ok(child);
      await waitForProfileDraft(child.id);
      await editor?.source.whenIdle();
      if (!renderer) throw new Error("native profile editor is not rendered");
      await showSectionOf("Instructions follow source ID");
      const sourceInputReady = await renderer.screen.waitFor(() => {
        const input = renderer?.screen.queryByRole("textbox", {
          name: "Instructions follow source ID",
        });
        return input?.node?.state.disabled === false ? input : null;
      });
      assert.ok(
        sourceInputReady?.node?.bounds,
        `Instruction source input is not enabled after the child draft loaded: ${JSON.stringify(
          nativeInputEvidence("Instructions follow source ID"),
        )}`,
      );

      await fillTextbox("Instructions follow source ID", source.id);
      await clickButton("Follow instructions source", "profile.instructions.follow");
      await renderer?.screen.waitForText(
        new RegExp(`Following instructions from ${source.id}`, "u"),
      );
      assert.ok(renderer?.screen.captureText().includes(source.id));
      assert.ok(renderer?.screen.captureText().includes(sourceText.split("\n")[0] ?? ""));

      await clickButton("Freeze instructions", "profile.instructions.freeze");
      await renderer?.screen.waitForText(/Instructions frozen in draft · Save to publish/u);
      await clickButton("Detach instructions", "profile.instructions.detach");
      await renderer?.screen.waitForText(/Instructions detached in draft · Save to publish/u);

      const temporaryText = "This override should be discarded.";
      await fillTextbox("Profile instructions", temporaryText);
      await clickButton("Discard ALL profile changes", "profile.discard");
      await renderer?.screen.waitForText(/\bDiscarded ALL profile changes\b/u);
      assert.equal(peer.resolveDraft(child.id).sections.instructions.values["text"], "");
      assert.equal(peer.hasUnsavedChanges(child.id), false);
      await reopenEditor();

      await fillTextbox("Instructions follow source ID", source.id);
      await clickButton("Follow instructions source", "profile.instructions.follow");
      await clickButton("Save ALL profile changes", "profile.save");
      await renderer?.screen.waitForText(/\bSaved\b/u);

      await closeEditor();
      application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
      connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      peer = createRemoteProfilePeer(connection);
      await peer.openWorkspace();
      const selected = await peer.selectProfile(child.id);
      await createEditor({
        id: selected.runtime.profile.id,
        label: selected.runtime.profile.label,
      });
      await clickButton("Show instructions controls", "profile.instructions.section");
      const reopenedInstructions = await renderer?.screen.waitFor(() => {
        const input = renderer?.screen.queryByRole("textbox", { name: "Profile instructions" });
        return input?.node?.value === sourceText ? input : null;
      });
      assert.ok(
        reopenedInstructions,
        `Reopened instructions did not retain the saved value: ${renderer?.screen.captureText()}`,
      );
      assert.equal(reopenedInstructions.node?.value, sourceText);
      const reopenedProfile = peer.resolveDraft(child.id);
      assert.equal(reopenedProfile.sections.instructions.values["text"], sourceText);
      const instructionsOrigin = reopenedProfile.sections.instructions.provenance["/text"];
      const savedSource = peer.listProfiles().find(({ id }) => id === source.id);
      assert.ok(savedSource);
      assert.equal(instructionsOrigin?.kind, "saved");
      assert.equal(instructionsOrigin?.profileId, source.id);
      assert.equal(instructionsOrigin?.revision, savedSource.revision);
      if (!renderer) throw new Error("native profile editor is not rendered");
      const inputBounds = reopenedInstructions.node?.bounds;
      assert.ok(inputBounds);
      const inputPlacement = renderer.output.rendered.layout.placements.find(
        ({ id }) => id === reopenedInstructions.nodeId,
      );
      assert.ok(inputPlacement);
      assert.equal(inputPlacement.rect.x, inputBounds.column);
      assert.equal(inputPlacement.rect.y, inputBounds.row);
      const frameRows = renderer.screen.captureText().split("\n");
      const expectedLines = sourceText.split("\n");
      const displayedLines = expectedLines.map((_, index) => {
        const row = frameRows[inputPlacement.contentRect.y + index];
        assert.ok(row, `Missing rendered instruction row ${index}`);
        return row
          .slice(
            inputPlacement.contentRect.x,
            inputPlacement.contentRect.x + inputPlacement.contentRect.width,
          )
          .replace(/[ \t]+$/u, "");
      });
      assert.deepEqual(displayedLines, expectedLines);
      assert.equal(peer.getInstructionsSourceKind(child.id), "follow");
      assert.equal(peer.getInstructionsFollowSourceId(child.id), source.id);
      assert.ok(renderer?.screen.captureText().includes(source.id));

      await clickButton("Show full profile settings", "profile.section.toggle");
      const compact = await renderer?.user.resize({ columns: 40, rows: 24 });
      assert.ok(compact?.ok);
      await renderer?.user.idle();
      await editor?.source.whenIdle();
      assertReachable("textbox", "New profile name", 40, 24);
      for (const name of [
        "Create profile",
        "Save as copy",
        "Save ALL profile changes",
        "Discard ALL profile changes",
      ])
        assertReachable("button", name, 40, 24);
      await clickButton("Show instructions controls", "profile.instructions.section");
      assertReachable("textbox", "Profile instructions", 40, 24);
      assertReachable("textbox", "Instructions follow source ID", 40, 24);
      for (const name of [
        "Follow instructions source",
        "Freeze instructions",
        "Detach instructions",
        "Save ALL profile changes",
        "Discard ALL profile changes",
      ])
        assertReachable("button", name, 40, 24);
      assert.ok(renderer?.screen.captureText().includes(sourceText.split("\n")[0] ?? ""));
      assert.ok(renderer?.screen.captureText().includes("Temporary preview · Save ALL"));
      assert.ok(peer.getProfileEditorState(child.id)?.guard);
    } catch (cause) {
      if (renderer) {
        context.diagnostic(
          JSON.stringify(
            {
              failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
              profileName: nativeInputEvidence("New profile name"),
            },
            (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
            2,
          ),
        );
      }
      throw cause;
    } finally {
      await closeEditor();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

void test(
  "workspace presentations preserve profile instructions navigation",
  { timeout: 180_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-workspace-instructions-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let renderer: ReturnType<typeof testRender> | undefined;
    let step = "initializing";

    try {
      for (const presentation of ["full", "minimal"] as const) {
        const profileName = `Workspace ${presentation} instructions`;
        const instructionText = "Use concise replies.";
        step = `start ${presentation} presentation`;
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          runUi: async (workspace, runtime) => {
            const view = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 50 },
              actionRegistry: workspace.source.actionRegistry,
            });
            await enterNativeWorkspace(workspace, view);
            renderer = view;

            async function clickButton(name: string, commandId: string): Promise<void> {
              await showSectionOf(name);
              const result = await view.user.clickTarget(view.screen.getByRole("button", { name }));
              assert.ok(result.ok, `${name} could not be clicked: ${view.screen.captureText()}`);
              assert.equal(baseCommandId(result.value.command?.commandId), commandId);
              assert.equal(result.value.pointer?.activated, true);
              const idle = await view.user.idle();
              assert.ok(idle.ok, `${name} did not settle: ${view.screen.captureText()}`);
            }

            async function showSectionOf(name: string): Promise<void> {
              const id = sectionOf(name);
              // Minimal keeps the compact editor at any width: no Settings shell, no nav.
              if (!id || view.frame.columns < 100 || presentation === "minimal") return;
              // The nav buttons are named by section label.
              const label = id === "profiles" ? "Profiles" : "General";
              // The topbar also carries a "Profiles" button; the nav is the enabled one in the left rail.
              const findNav = () =>
                view.accessibility.nodes.find(
                  (node) =>
                    node.role === "button" &&
                    node.name === label &&
                    !node.state.disabled &&
                    (node.bounds?.column ?? NaN) < 26,
                );
              await waitForNativeWorkspace(
                workspace,
                view,
                () => findNav() !== undefined,
                `${label} nav`,
              );
              const nav = findNav();
              assert.ok(nav?.bounds);
              assert.ok((await view.user.click(nav.bounds.column + 1, nav.bounds.row)).ok);
              assert.ok((await view.user.idle()).ok);
            }

            async function showInstructions(): Promise<void> {
              if (presentation === "minimal")
                await clickButton("Show instructions controls", "profile.instructions.section");
              else await showSectionOf("Profile instructions");
            }

            async function openProfiles(): Promise<void> {
              await mountedAction(workspace.source.actionRegistry, "workspace.profiles")();
              assert.ok((await view.user.idle()).ok);
              await showSectionOf("New profile name");
            }

            async function untilDraftOpen(): Promise<void> {
              await waitForNativeWorkspace(
                workspace,
                view,
                () =>
                  /ALL profile changes:/u.test(view.screen.captureText()) &&
                  !/Updating whole profile draft/u.test(view.screen.captureText()),
                "whole-profile editor opening",
              );
            }

            async function fillTextbox(name: string, value: string): Promise<void> {
              await showSectionOf(name);
              const input = await view.screen.waitFor(() => {
                const candidate = view.screen.queryByRole("textbox", { name });
                return candidate?.node?.state.disabled === false && candidate.node.bounds
                  ? candidate
                  : null;
              });
              assert.ok(input, `${name} is unavailable: ${view.screen.captureText()}`);
              const click = await view.user.clickTarget(input);
              assert.ok(click.ok, `${name} did not receive focus: ${view.screen.captureText()}`);
              const fill = await view.user.fill(value);
              assert.ok(fill.ok, `${name} rejected input: ${view.screen.captureText()}`);
              assert.ok((await view.user.idle()).ok);
              assert.equal(view.screen.getByRole("textbox", { name }).node?.value, value);
              await untilDraftOpen();
            }

            async function assertTargets(columns: number, rows: number): Promise<void> {
              const targets = [
                ["textbox", "New profile name"],
                ["textbox", "Profile instructions"],
                ["textbox", "Instructions follow source ID"],
                ["button", "Create profile"],
                ["button", "Save as copy"],
                ["button", "Save ALL profile changes"],
                ["button", "Discard ALL profile changes"],
                ["button", "Follow instructions source"],
                ["button", "No followed instructions"],
                ["button", "Instructions detached"],
              ] as const;
              for (const [role, name] of targets) {
                await showSectionOf(name);
                const target = view.screen.getByRole(role, { name });
                const bounds = target.node?.bounds;
                assert.ok(bounds, `${name} has no native bounds: ${view.screen.captureText()}`);
                assert.ok(
                  bounds.column >= 0 &&
                    bounds.row >= 0 &&
                    bounds.width > 0 &&
                    bounds.height > 0 &&
                    bounds.column + bounds.width <= columns &&
                    bounds.row + bounds.height <= rows,
                  `${name} is clipped at ${columns}x${rows}: ${view.screen.captureText()}`,
                );
              }
            }

            async function waitForLoadedInstructions(value: string): Promise<void> {
              const current = () => {
                const input = view.screen.queryByRole("textbox", { name: "Profile instructions" });
                return input?.node?.state.disabled === false && input.node.value === value;
              };
              if (current()) return;

              await new Promise<void>((resolve, reject) => {
                let checking = false;
                let settled = false;
                let unsubscribe: (() => void) | undefined;
                const finish = (cause?: Error): void => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timeout);
                  unsubscribe?.();
                  if (cause) reject(cause);
                  else resolve();
                };
                const check = (): void => {
                  if (settled || checking) return;
                  checking = true;
                  void view.user.idle().then(
                    (idle) => {
                      checking = false;
                      if (!idle.ok)
                        finish(
                          new Error(
                            `Workspace renderer idle failed: ${idle.error.received.join(", ")}`,
                          ),
                        );
                      else if (current()) finish();
                      return null;
                    },
                    (cause: unknown) => {
                      checking = false;
                      finish(cause instanceof Error ? cause : new Error(String(cause)));
                      return null;
                    },
                  );
                };
                const timeout = setTimeout(
                  () =>
                    finish(
                      new Error(
                        `Profile reload did not publish the saved instructions\n${view.screen.captureText()}`,
                      ),
                    ),
                  5_000,
                );
                unsubscribe = workspace.source.subscribe(check);
                check();
              });
            }

            try {
              assert.equal(view.native.acknowledgement.accepted, true);
              assert.equal(view.native.applied.columns, 100);
              assert.equal(view.native.applied.rows, 50);

              step = `${presentation}: navigate to Profiles`;
              await openProfiles();
              await untilDraftOpen();
              const nameInput = await view.screen.waitFor(() => {
                const input = view.screen.queryByRole("textbox", { name: "New profile name" });
                return input?.node?.state.disabled === false ? input : null;
              });
              assert.ok(nameInput, `Profiles did not load: ${view.screen.captureText()}`);

              step = `${presentation}: create profile and open instructions`;
              await fillTextbox("New profile name", profileName);
              await clickButton("Create profile", "profile.create");
              await view.screen.waitForText(profileName, { exact: false });
              await untilDraftOpen();
              await showInstructions();
              await assertTargets(100, 50);

              step = `${presentation}: save instructions`;
              await fillTextbox("Profile instructions", instructionText);
              await clickButton("Save ALL profile changes", "profile.save");
              await view.screen.waitForText(/\bSaved\b/u);

              step = `${presentation}: verify saved value through a fresh private peer`;
              if (!runtime) throw new Error("private runtime is unavailable");
              const verificationConnection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const verificationPeer = createRemoteProfilePeer(verificationConnection);
                await verificationPeer.openWorkspace();
                const savedProfile = verificationPeer
                  .listProfiles()
                  .find(({ label }) => label === profileName);
                assert.ok(savedProfile, `Saved profile is missing: ${profileName}`);
                const persisted = await verificationPeer.loadDraft(savedProfile.id);
                assert.equal(persisted.sections.instructions.values["text"], instructionText);
              } finally {
                await verificationConnection.close();
              }

              step = `${presentation}: close and reopen the real profile editor`;
              await clickButton("Close editor", "profile.close.request");
              const sessionInput = await view.screen.waitFor(() =>
                view.screen.queryByRole("textbox", { name: "Message input" }),
              );
              assert.ok(sessionInput, `Editor did not close: ${view.screen.captureText()}`);
              await openProfiles();
              await untilDraftOpen();
              await showInstructions();
              step = `${presentation}: wait for actual profile reload into the editor`;
              await waitForLoadedInstructions(instructionText);
              assert.equal(
                view.screen.getByRole("textbox", { name: "Profile instructions" }).node?.value,
                instructionText,
              );
              await assertTargets(100, 50);

              step = `${presentation}: resize instructions editor to compact viewport`;
              assert.equal((await view.user.resize({ columns: 40, rows: 24 })).ok, true);
              assert.ok((await view.user.idle()).ok);
              assert.equal(view.native.applied.columns, 40);
              assert.equal(view.native.applied.rows, 24);
              // Below 100 columns the compact editor opens on Appearance; the shell's General is its Instructions section.
              if (presentation === "full")
                await clickButton("Show instructions controls", "profile.instructions.section");
              assert.equal(
                view.screen.getByRole("textbox", { name: "Profile instructions" }).node?.value,
                instructionText,
              );
              await assertTargets(40, 24);
            } catch (cause) {
              context.diagnostic(
                JSON.stringify(
                  {
                    presentation,
                    step,
                    failure:
                      cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
                    frame: view.screen.captureText(),
                  },
                  (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
                  2,
                ),
              );
              throw cause;
            } finally {
              assert.equal(view.dispose().ok, true);
              renderer = undefined;
            }
          },
        });
      }
    } finally {
      renderer?.dispose();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
