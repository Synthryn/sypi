import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { SidebarLayoutV1 } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

const viewports = [
  { columns: 120, rows: 40 },
  { columns: 80, rows: 40 },
];
const layout = (visible: boolean, side: "left" | "right", expanded = true): SidebarLayoutV1 => ({
  version: 1,
  modules: [{ key: "core.runtime-context", visible, side, position: 0, expanded }],
});

async function bounded<T>(request: Promise<T>, phase: string, deadlineMs = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${phase} did not settle within ${deadlineMs}ms`)),
          deadlineMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function fixture(
  mode: "full" | "minimal",
  viewport: (typeof viewports)[number],
  capturedCount = 1,
) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-main-sidebar-"));
  let application: Awaited<ReturnType<typeof startPrivateRuntimeApplication>> | undefined;
  let raw: PrivateLocalConnection | undefined;
  let otherRaw: PrivateLocalConnection | undefined;
  let workspace: ReturnType<typeof createClientWorkspace> | undefined;
  let renderer: ReturnType<typeof testRender> | undefined;
  let releaseRead: (() => void) | undefined;
  const reads: Promise<void>[] = [];
  const readOutcomes: ("pending" | "fulfilled" | "rejected")[] = [];
  const readListeners = new Set<() => void>();
  let disposal: Promise<void> | undefined;

  async function cleanup(): Promise<void> {
    releaseRead?.();
    readListeners.clear();
    const failures: unknown[] = [];
    try {
      if (renderer) assert.equal(renderer.dispose().ok, true);
    } catch (cause) {
      failures.push(cause);
    }
    try {
      workspace?.dispose();
    } catch (cause) {
      failures.push(cause);
    }
    try {
      await bounded(
        Promise.resolve().then(() => raw?.close()),
        "connection close",
        2000,
      );
    } catch (cause) {
      failures.push(cause);
    }
    try {
      await bounded(
        Promise.resolve().then(() => otherRaw?.close()),
        "other connection close",
        2000,
      );
    } catch (cause) {
      failures.push(cause);
    }
    const ownedReads = Array.from(reads);
    try {
      await bounded(Promise.allSettled(ownedReads), "owned refresh cleanup", 2000);
    } catch (cause) {
      failures.push(cause);
    }
    try {
      await bounded(
        Promise.resolve().then(() => application?.waitForActiveDispatches()),
        "runtime dispatch drain",
        2000,
      );
    } catch (cause) {
      failures.push(cause);
    }
    let runtimeClosed = application === undefined;
    try {
      await bounded(
        Promise.resolve().then(() => application?.close()),
        "runtime close",
        2000,
      );
      runtimeClosed = true;
    } catch (cause) {
      failures.push(cause);
    }
    if (runtimeClosed) {
      try {
        rmSync(temporary, { recursive: true, force: true });
      } catch (cause) {
        failures.push(cause);
      }
    } else {
      failures.push(
        new Error(`Runtime close unconfirmed; owned temporary directory retained: ${temporary}`),
      );
    }
    if (failures.length) {
      const failure = new AggregateError(failures, "Sidebar native cleanup failed");
      throw failure;
    }
  }
  function dispose(): Promise<void> {
    disposal ??= cleanup();
    return disposal;
  }

  try {
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    raw = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const activeRaw = raw;
    let holdRead = false;
    let invalidRead = false;
    let runtimeReadCount = 0;
    let readEntered!: () => void;
    let heldGate = Promise.resolve();
    let entered = Promise.resolve();
    const connection: PrivateLocalConnection = {
      ...activeRaw,
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        if (request.kind === "request" && request.method === "client.runtime.open")
          runtimeReadCount++;
        const response = await activeRaw.sendFrame(frame);
        if (invalidRead && request.kind === "request" && request.method === "client.runtime.open") {
          invalidRead = false;
          const envelope = parseRpcEnvelope(response);
          assert.ok(envelope.kind === "response" && "result" in envelope);
          assert.ok(
            envelope.result !== null &&
              typeof envelope.result === "object" &&
              !Array.isArray(envelope.result),
          );
          assert.ok("profile" in envelope.result);
          return encodeRpcResponse(request.id, {
            result: { ...envelope.result, savedSidebar: null },
          });
        }
        if (holdRead && request.kind === "request" && request.method === "client.runtime.open") {
          holdRead = false;
          readEntered();
          await heldGate;
        }
        return response;
      },
    };
    const peer = createRemoteProfilePeer(connection);
    otherRaw = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const otherPeer = createRemoteProfilePeer(otherRaw);
    const other = await peer.createProfile("Other");
    assert.ok(other.status === "created");
    const initial = await peer.openWorkspace();
    const profileId = initial.runtime.profile.id;
    assert.notEqual(profileId, other.profile.id);
    // A client-accepted active fixture projection exercises input without claiming a provider admission.
    const frame = new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: initial.runtime.projection.identity,
        cursor: "0",
        state: {
          runtime: "active",
          completedStreams: [],
          waitingApprovals: [],
          submissions: [
            {
              clientId: "private-user",
              submissionId: "layout-admission",
              disposition: "started",
              terminal: null,
              execution: {
                profileId,
                runId: "layout-run",
                generation: "layout-generation",
                configRevision: "layout-revision",
              },
            },
          ],
        },
        recent: [],
      })}\n`,
    );
    const projection = replayEventProjection(frame, []);
    assert.ok(projection.status === "applied");
    const runtime = {
      ...initial.runtime,
      projection: projection.projection,
      transcript:
        capturedCount === 1
          ? [
              {
                id: "layout-history",
                kind: "assistant" as const,
                status: "running" as const,
                title: "assistant",
                content: "Conversation retained across saved sidebar changes",
              },
            ]
          : Array.from({ length: capturedCount }, (_, index) => ({
              id: `layout-history-${index}`,
              kind: "assistant" as const,
              status: index === capturedCount - 1 ? ("running" as const) : ("completed" as const),
              title: "assistant",
              content: `Captured entry ${String(index).padStart(2, "0")}`,
            })),
    };
    workspace = createClientWorkspace({
      initialSnapshot: runtime,
      initialSnapshotFrame: frame,
      presentationMode: mode,
      profilePeer: {
        ...peer,
        refreshSavedSidebar(owner, signal) {
          const refresh = peer.refreshSavedSidebar?.bind(peer);
          assert.ok(refresh);
          const request = refresh(owner, signal);
          const index = reads.length;
          reads.push(request);
          readOutcomes.push("pending");
          void request.then(
            () => {
              readOutcomes[index] = "fulfilled";
              return undefined;
            },
            () => {
              readOutcomes[index] = "rejected";
              return undefined;
            },
          );
          const listeners = Array.from(readListeners);
          for (const listener of listeners) listener();
          return request;
        },
      },
      requestResync: (reason) => {
        throw new Error(`Unexpected resync: ${reason}`);
      },
      sendFrame: async () => {
        throw new Error("Layout changes must not submit a provider request");
      },
      initialStopTarget: {
        identity: runtime.projection.identity,
        submissionId: "layout-admission",
        execution: {
          profileId,
          runId: "layout-run",
          generation: "layout-generation",
          configRevision: "layout-revision",
        },
        status: "active",
      },
      approvalPeer: peer,
    });
    const activeWorkspace = workspace;
    renderer = renderNode(createElement(activeWorkspace.Frame), {
      viewport,
      actions: activeWorkspace.actions,
    });
    const activeRenderer = renderer;
    if (reads.length) await bounded(Promise.all(reads), "initial consumer saved reads");
    function sidebarDiagnostic(phase: string): string {
      const saved = peer.getSavedSidebar?.(
        activeWorkspace.session.snapshot?.profile.id ?? profileId,
      );
      return JSON.stringify({
        phase,
        viewport,
        bootstrap: {
          status: "fulfilled",
          profileId: initial.runtime.profile.id,
          savedStatus:
            "producer" in initial.savedSidebar
              ? initial.savedSidebar.state.status
              : initial.savedSidebar.status,
        },
        saved: saved
          ? {
              profileId: saved.state.profileId,
              status: saved.state.status,
              basis: saved.state.status === "ready" ? saved.state.basis : undefined,
              producer: saved.producer,
            }
          : null,
        readCount: reads.length,
        readOutcomes: readOutcomes.slice(-8),
        identity: activeWorkspace.session.snapshot?.projection.identity,
        text: activeRenderer.screen.captureText().slice(0, 2400),
        panel:
          activeRenderer.screen.queryByRole("region", { name: "runtime context" })?.node?.bounds ??
          null,
        dialog:
          activeRenderer.screen.queryByRole("dialog", { name: "Runtime context details" })?.node
            ?.bounds ?? null,
      });
    }
    // The rail's "Runtime context" card: title row, profile row (icon + label), run-state row.
    // Rows are read from painted spans inside the region, not from adjacent transcript text.
    function hasPaintedRuntimeCard(): boolean {
      const bounds = activeRenderer.screen.queryByRole("region", { name: "runtime context" })?.node
        ?.bounds;
      if (!bounds) return false;
      const rows = Array.from({ length: bounds.height }, (_, index) =>
        activeRenderer.frame.spans
          .filter(
            (span) =>
              span.row === bounds.row + index &&
              span.startColumn >= bounds.column &&
              span.startColumn + span.width <= bounds.column + bounds.width,
          )
          .toSorted((a, b) => a.startColumn - b.startColumn)
          .map((span) => span.text)
          .join("")
          // The runtime card draws its own box border inside the region.
          .replace(/[│╭╮╰╯─]/gu, "")
          .trim(),
      );
      const label = activeWorkspace.session.snapshot?.profile.label;
      return (
        label !== undefined &&
        rows.includes("Runtime context") &&
        rows.some((row) => row.endsWith(label)) &&
        // The 19-column rail clips "active run · Available" to its first cells.
        rows.some((row) => row.startsWith("active run ·"))
      );
    }
    assert.equal(
      peer.getSavedSidebar?.(profileId)?.state.status,
      "ready",
      sidebarDiagnostic("initial canonical saved cut"),
    );
    await activeRenderer.user.idle();
    async function refreshEntered(index: number): Promise<void> {
      let listener: (() => void) | undefined;
      try {
        await bounded(
          new Promise<void>((resolve) => {
            listener = () => {
              if (reads.length > index) resolve();
            };
            readListeners.add(listener);
            listener();
          }),
          "actual saved-sidebar refresh entry",
        );
      } finally {
        if (listener) readListeners.delete(listener);
      }
    }
    async function refreshAfter(
      index: number,
      expected: "ready" | "invalid-producer" = "ready",
    ): Promise<void> {
      let readIndex = index;
      for (let observed = 0; observed < 2; observed++) {
        await refreshEntered(readIndex);
        const request = reads[readIndex];
        assert.ok(request);
        try {
          await bounded(request, "actual saved-sidebar refresh reply");
          break;
        } catch (cause) {
          if (
            expected === "ready" &&
            observed === 0 &&
            cause instanceof Error &&
            "status" in cause &&
            cause.status === "stale"
          ) {
            readIndex++;
            continue;
          }
          const detail =
            cause instanceof Error ? cause.message.slice(0, 512) : "unknown read failure";
          throw new Error(
            `${sidebarDiagnostic("saved read failed before coherent cut")}: ${detail}`,
            {
              cause,
            },
          );
        }
      }
      assert.equal(readOutcomes[readIndex], "fulfilled", sidebarDiagnostic("saved read terminal"));
      const owner = activeWorkspace.session.snapshot?.profile.id;
      assert.ok(owner);
      if (expected === "ready") {
        assert.equal(
          peer.getSavedSidebar?.(owner)?.state.profileId,
          owner,
          sidebarDiagnostic("saved read owner"),
        );
        assert.equal(
          peer.getSavedSidebar?.(owner)?.state.status,
          "ready",
          sidebarDiagnostic("saved read ready cut"),
        );
      } else
        assert.equal(
          peer.getSavedSidebar?.(owner),
          undefined,
          sidebarDiagnostic("invalid producer refused"),
        );
      await activeRenderer.user.idle();
    }
    async function edit(value: SidebarLayoutV1, owner = profileId): Promise<void> {
      const opened = await peer.openProfileEditor(owner);
      assert.ok("result" in opened);
      assert.equal(opened.result.status, "opened");
      const guard = peer.getProfileEditorState(owner)?.guard;
      assert.ok(guard);
      const updated = await peer.setSidebarLayout(owner, guard, value);
      assert.ok("result" in updated);
      assert.equal(updated.result.status, "updated");
    }
    async function save(owner = profileId): Promise<number> {
      const guard = peer.getProfileEditorState(owner)?.guard;
      assert.ok(guard);
      const index = reads.length;
      const saved = await peer.saveProfileEditor(owner, guard);
      assert.ok("result" in saved);
      assert.equal(saved.result.status, "saved");
      return index;
    }
    return {
      peer,
      workspace: activeWorkspace,
      renderer: activeRenderer,
      profileId,
      otherId: other.profile.id,
      selectExternally: () => otherPeer.selectProfile(other.profile.id),
      async invalidateExternally() {
        await otherPeer.openProfileEditor(other.profile.id);
        const guard = otherPeer.getProfileEditorState(other.profile.id)?.guard;
        assert.ok(guard);
        const updated = await otherPeer.setSidebarLayout(
          other.profile.id,
          guard,
          layout(false, "left"),
        );
        assert.ok("result" in updated && updated.result.status === "updated");
        const current = otherPeer.getProfileEditorState(other.profile.id)?.guard;
        assert.ok(current);
        const saved = await otherPeer.saveProfileEditor(other.profile.id, current);
        assert.ok("result" in saved && saved.result.status === "saved");
      },
      runtimeReadCount: () => runtimeReadCount,
      invalidateNextRead: () => {
        invalidRead = true;
      },
      reads,
      refreshEntered,
      refreshAfter,
      sidebarDiagnostic,
      hasPaintedRuntimeCard,
      edit,
      save,
      holdNextRead() {
        entered = new Promise<void>((resolve) => {
          readEntered = resolve;
        });
        heldGate = new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
        holdRead = true;
      },
      entered: () => entered,
      release: () => releaseRead?.(),
      dispose,
    };
  } catch (cause) {
    try {
      await dispose();
    } catch (cleanupFailure) {
      const failure = new AggregateError(
        [cause, cleanupFailure],
        "Sidebar construction and cleanup failed",
        { cause: cleanupFailure },
      );
      throw failure;
    }
    throw cause;
  }
}

async function withFixture(
  mode: "full" | "minimal",
  viewport: (typeof viewports)[number],
  run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
  capturedCount = 1,
): Promise<void> {
  const f = await fixture(mode, viewport, capturedCount);
  let failed = false;
  let primaryFailure: unknown;
  try {
    await run(f);
  } catch (cause) {
    failed = true;
    primaryFailure = cause;
  }
  try {
    await f.dispose();
  } catch (cause) {
    if (failed) {
      const failure = new AggregateError(
        [primaryFailure, cause],
        "Sidebar case and cleanup failed",
        {
          cause,
        },
      );
      throw failure;
    }
    throw cause;
  }
  if (failed) throw primaryFailure;
}

// A row that begins with the "active run" label, inside a card or not: card borders are chrome.
const ACTIVE_RUN_ROW = /^[\s\u2500-\u257f]*active run(?:[\s\u2500-\u257f]|$)/u;

void test(
  "saved sidebar layout updates Full without replacing conversation state",
  { timeout: 100_000 },
  async () => {
    for (const viewport of viewports) {
      await withFixture("full", viewport, async (f) => {
        await f.renderer.user.idle();
        const composer = f.renderer.screen.getByRole("textbox", { name: "Message input" });
        assert.equal((await f.renderer.user.clickTarget(composer)).ok, true);
        assert.equal((await f.renderer.user.fill("Keep this message")).ok, true);
        assert.ok(composer.nodeId);
        assert.equal((await f.renderer.user.keyboard({ key: "Home" })).ok, true);
        for (let step = 0; step < 5; step++) {
          assert.equal((await f.renderer.user.keyboard({ key: "ArrowRight" })).ok, true);
        }
        for (let step = 0; step < 4; step++) {
          assert.equal(
            (await f.renderer.user.keyboard({ key: "ArrowRight", modifiers: ["shift"] })).ok,
            true,
          );
        }
        const original = f.workspace.session.snapshot;
        assert.equal(
          f.peer.getSavedSidebar?.(f.profileId)?.state.status,
          "ready",
          f.sidebarDiagnostic("Full initial saved state"),
        );
        assert.equal(
          original?.profile.id,
          f.profileId,
          f.sidebarDiagnostic("Full initial identity"),
        );
        assert.equal(
          f.hasPaintedRuntimeCard(),
          true,
          f.sidebarDiagnostic("Full initial semantic paint"),
        );
        const left = f.renderer.screen.getByRole("region", { name: "runtime context" });
        assert.ok(left.node?.bounds && composer.node?.bounds);
        // The reference layout keeps Sessions on the left; saved modules live in the right inspector rail.
        assert.ok(left.node.bounds.column > composer.node.bounds.column);
        await f.edit(layout(true, "right"));
        await f.renderer.user.idle();
        assert.equal(
          f.renderer.screen.getByRole("region", { name: "runtime context" }).node?.bounds?.column,
          left.node.bounds.column,
        );
        await f.refreshAfter(await f.save());
        assert.equal(
          f.hasPaintedRuntimeCard(),
          true,
          f.sidebarDiagnostic("Full moved semantic paint"),
        );
        const moved = f.renderer.screen.getByRole("region", { name: "runtime context" });
        assert.ok(moved.node?.bounds);
        const currentComposer = f.renderer.screen.getByRole("textbox", { name: "Message input" });
        assert.ok(currentComposer.node?.bounds);
        assert.ok(moved.node.bounds.column > currentComposer.node.bounds.column);
        f.renderer.screen.assertFocus(composer.nodeId);
        assert.equal((await f.renderer.user.text("that")).ok, true);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Keep that message",
        );
        await f.edit(layout(true, "right", false));
        await f.refreshAfter(await f.save());
        assert.equal(f.hasPaintedRuntimeCard(), false);
        assert.ok(f.renderer.screen.getByRole("button", { name: "Runtime context details" }));
        f.renderer.screen.assertFocus(composer.nodeId);
        assert.equal((await f.renderer.user.text("!")).ok, true);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Keep that! message",
        );
        await f.edit(layout(false, "left"));
        await f.refreshAfter(await f.save());
        assert.equal(f.hasPaintedRuntimeCard(), false);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
          composer.nodeId,
        );
        f.renderer.screen.assertFocus(composer.nodeId);
        assert.equal((await f.renderer.user.keyboard({ key: "Backspace" })).ok, true);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Keep that message",
        );
        assert.equal((await f.renderer.user.keyboard({ key: "End" })).ok, true);
        assert.equal((await f.renderer.user.text("!")).ok, true);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Keep that message!",
        );
        assert.deepEqual(f.workspace.session.snapshot, original);
        assert.match(f.renderer.screen.captureText(), /Conversation retained/u);
        assert.equal(
          f.renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
          false,
        );
        // Approvals leaves the idle footer; its command stays reachable from the palette.
        assert.ok(f.workspace.actions["workspace.approvals"]);
      });
    }
  },
);

void test(
  "saved sidebar invalidation and replacement remain workspace fenced",
  { timeout: 100_000 },
  async () => {
    for (const viewport of viewports) {
      await withFixture("full", viewport, async (f) => {
        await f.renderer.user.idle();
        const composer = f.renderer.screen.getByRole("textbox", { name: "Message input" });
        assert.equal((await f.renderer.user.clickTarget(composer)).ok, true);
        assert.equal((await f.renderer.user.fill("Owner-bound draft")).ok, true);
        await f.edit(layout(false, "left"));
        f.holdNextRead();
        const index = await f.save();
        await bounded(f.entered(), "held actual saved read");
        await f.renderer.user.idle();
        assert.match(f.renderer.screen.captureText(), /Saved sidebar unavailable/u);
        assert.equal(f.peer.getSavedSidebar?.(f.otherId), undefined);
        const selected = await f.selectExternally();
        f.workspace.updateSnapshot(
          selected.runtime,
          selected.snapshotFrame,
          selected.pendingApproval,
          selected.activeStop,
          selected.nextDestination,
        );
        const current = f.workspace.session.snapshot;
        // A resync from another live owner does not populate this consumer peer's saved cache.
        assert.equal(f.peer.getSavedSidebar?.(f.otherId), undefined);
        f.release();
        const old = f.reads[index];
        assert.ok(old);
        const [settled] = await bounded(Promise.allSettled([old]), "old owner completion");
        assert.equal(settled?.status, "rejected");
        await f.refreshAfter(index + 1);
        assert.equal(f.peer.getSavedSidebar?.(f.otherId)?.state.status, "ready");
        await f.renderer.user.idle();
        assert.deepEqual(f.workspace.session.snapshot, current);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
          composer.nodeId,
        );
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Owner-bound draft",
        );
        await f.edit(layout(true, "right"), f.otherId);
        await f.refreshAfter(await f.save(f.otherId));
        assert.ok(f.peer.getSavedSidebar?.(f.otherId)?.state.status === "ready");
        f.invalidateNextRead();
        await f.edit(layout(true, "left"), f.otherId);
        const invalidIndex = await f.save(f.otherId);
        await f.refreshAfter(invalidIndex, "invalid-producer");
        assert.equal(f.peer.getSavedSidebar?.(f.otherId), undefined);
        assert.match(f.renderer.screen.captureText(), /Saved sidebar unavailable/u);
        const recoveryIndex = f.reads.length;
        f.workspace.updateSnapshot(
          selected.runtime,
          selected.snapshotFrame,
          selected.pendingApproval,
          selected.activeStop,
          selected.nextDestination,
        );
        await f.refreshAfter(recoveryIndex);
        assert.equal(f.peer.getSavedSidebar?.(f.otherId)?.state.status, "ready");
        f.workspace.disconnect();
        await f.renderer.user.idle();
        assert.match(f.renderer.screen.captureText(), /Saved sidebar unavailable/u);
        assert.equal(f.hasPaintedRuntimeCard(), false);
        await f.dispose();
        const readsAtDispose = f.reads.length;
        const refresh = f.peer.refreshSavedSidebar?.bind(f.peer);
        assert.ok(refresh);
        await assert.rejects(
          refresh({
            runtimeId: selected.runtime.projection.identity.runtimeId,
            profileId: f.otherId,
          }),
        );
        assert.equal(f.reads.length, readsAtDispose);
      });
      // A distinct lifetime exercises workspace-only withdrawal, not transport shutdown.
      await withFixture("full", viewport, async (f) => {
        const selected = await f.selectExternally();
        const profileReadIndex = f.reads.length;
        f.workspace.updateSnapshot(
          selected.runtime,
          selected.snapshotFrame,
          selected.pendingApproval,
          selected.activeStop,
          selected.nextDestination,
        );
        await f.refreshAfter(profileReadIndex);
        const composer = f.renderer.screen.getByRole("textbox", { name: "Message input" });
        assert.equal((await f.renderer.user.clickTarget(composer)).ok, true);
        assert.equal((await f.renderer.user.fill("Disposed owner draft")).ok, true);
        f.holdNextRead();
        const foreground = f.peer.openWorkspace();
        const foregroundOutcome = foreground.then(
          (value) => ({ status: "fulfilled" as const, value }),
          (reason: unknown) => ({ status: "rejected" as const, reason }),
        );
        await bounded(f.entered(), "held foreground workspace entry");
        const index = f.reads.length;
        await f.invalidateExternally();
        await f.refreshEntered(index);
        const queued = f.reads[index];
        assert.ok(queued);
        const queuedOutcome = Promise.allSettled([queued]);
        let updates = 0;
        const unsubscribe = f.workspace.subscribe(() => {
          updates++;
        });
        try {
          f.workspace.dispose();
          const updatesAtDispose = updates;
          const ownerAtDispose = f.workspace.session.snapshot;
          const paintAtDispose = f.renderer.screen.captureText();
          const requestsAtDispose = f.runtimeReadCount();
          f.release();
          const result = await bounded(
            foregroundOutcome,
            "foreground survives workspace-only disposal",
          );
          if (result.status === "rejected") throw result.reason;
          assert.equal(result.value.runtime.profile.id, f.otherId);
          const [withdrawn] = await bounded(queuedOutcome, "workspace-owned queued withdrawal");
          assert.equal(withdrawn?.status, "rejected");
          if (withdrawn?.status === "rejected") {
            assert.ok(withdrawn.reason instanceof Error);
            assert.equal(withdrawn.reason.name, "AbortError");
          }
          assert.equal(f.runtimeReadCount(), requestsAtDispose);
          assert.deepEqual(f.workspace.session.snapshot, ownerAtDispose);
          assert.equal(f.renderer.screen.captureText(), paintAtDispose);
          assert.equal(updates, updatesAtDispose);
          const refresh = f.peer.refreshSavedSidebar?.bind(f.peer);
          assert.ok(refresh);
          await bounded(
            refresh({
              runtimeId: selected.runtime.projection.identity.runtimeId,
              profileId: f.otherId,
            }),
            "live caller after workspace-only disposal",
          );
          assert.equal(f.runtimeReadCount(), requestsAtDispose + 1);
          assert.equal(f.peer.getSavedSidebar?.(f.otherId)?.state.status, "ready");
          assert.equal(updates, updatesAtDispose);
          assert.deepEqual(f.workspace.session.snapshot, ownerAtDispose);
          assert.equal(f.renderer.screen.captureText(), paintAtDispose);
        } finally {
          unsubscribe();
        }
      });
    }
  },
);

void test(
  "Minimal sidebar details preserve its distinct composition",
  { timeout: 100_000 },
  async () => {
    for (const viewport of viewports) {
      await withFixture("minimal", viewport, async (f) => {
        await f.renderer.user.idle();
        const composer = f.renderer.screen.getByRole("textbox", { name: "Message input" });
        assert.equal((await f.renderer.user.clickTarget(composer)).ok, true);
        assert.equal((await f.renderer.user.fill("Minimal draft")).ok, true);
        await f.edit(layout(true, "right"));
        await f.refreshAfter(await f.save());
        assert.equal(f.renderer.screen.queryByText(ACTIVE_RUN_ROW), null);
        const details = await f.renderer.user.clickTarget(
          f.renderer.screen.getByRole("button", { name: "Runtime context details" }),
        );
        assert.ok(details.ok);
        assert.equal(details.value.pointer?.activated, true);
        assert.ok(f.renderer.screen.getByRole("dialog", { name: "Runtime context details" }));
        assert.ok(
          f.renderer.screen.queryByText(ACTIVE_RUN_ROW),
          f.sidebarDiagnostic("Minimal details semantic paint"),
        );
        const escape = await f.renderer.user.keyboard({ key: "Escape" });
        assert.ok(escape.ok);
        assert.equal(escape.value.keyboard?.handled, true);
        await f.renderer.user.idle();
        assert.equal(
          f.renderer.screen.queryByRole("dialog", { name: "Runtime context details" }),
          null,
        );
        assert.equal(f.renderer.screen.queryByText(ACTIVE_RUN_ROW), null);
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
          composer.nodeId,
        );
        assert.equal(
          f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Minimal draft",
        );
        assert.equal(
          f.renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
          false,
        );
        // Approvals leaves the idle footer; its command stays reachable from the palette.
        assert.ok(f.workspace.actions["workspace.approvals"]);
      });
    }
  },
);

void test(
  "saved sidebar and workspace navigation preserve the transcript reading anchor",
  { timeout: 60_000 },
  async () => {
    // test-lint-allow vacuous-universal: the literal always adds the 80x24 viewport.
    for (const viewport of [...viewports, { columns: 80, rows: 24 }]) {
      await withFixture(
        "full",
        viewport,
        async (f) => {
          const assertCompactContext = () => {
            if (viewport.rows !== 24) return;
            assert.equal(f.hasPaintedRuntimeCard(), false);
            assert.ok(
              f.renderer.screen.getByRole("button", { name: "Runtime context details" }).node
                ?.bounds,
            );
          };
          assertCompactContext();
          const click = async (name: string) => {
            const result = await f.renderer.user.clickTarget(
              f.renderer.screen.getByRole("button", { name }),
            );
            assert.equal(result.ok, true, `${name}\n${f.renderer.screen.captureText()}`);
            await f.renderer.user.idle();
          };
          const firstPaintedEntry = () => {
            const painted = f.renderer.screen.captureText();
            const match = painted.match(/Captured entry \d{2}/u);
            assert.ok(match, painted);
            return match[0];
          };
          const composer = f.renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal((await f.renderer.user.clickTarget(composer)).ok, true);
          assert.equal((await f.renderer.user.fill("Keep my place in this conversation")).ok, true);
          await click("Earlier entries");
          const beforeKeyboard = firstPaintedEntry();
          assert.equal((await f.renderer.user.keyboard({ key: "Enter" })).ok, true);
          await f.renderer.user.idle();
          assert.notEqual(firstPaintedEntry(), beforeKeyboard);
          assert.match(f.renderer.screen.captureText(), /Reading /u);
          assert.doesNotMatch(f.renderer.screen.captureText(), /Captured entry 09/u);
          const anchor = firstPaintedEntry();
          const owner = f.workspace.session.snapshot;
          assert.ok(owner);

          await f.edit(layout(true, "right"));
          await f.refreshAfter(await f.save());
          assert.equal(firstPaintedEntry(), anchor);
          assertCompactContext();
          await click("Profiles");
          // Navigation is immediate; the Profiles section lands once the draft has loaded.
          await waitForNativeWorkspace(
            f.workspace,
            f.renderer,
            () => {
              const field = f.renderer.screen.queryByRole("textbox", { name: "Profile name" });
              return !!field?.node?.bounds && !field.node.state.disabled;
            },
            "current profile editor field",
          );
          await click("Close editor");
          await waitForNativeWorkspace(
            f.workspace,
            f.renderer,
            () =>
              !!f.renderer.screen.queryByRole("textbox", { name: "Message input" })?.node?.bounds &&
              f.renderer.screen.captureText().includes(anchor),
            "retained transcript reading page",
          );
          assertCompactContext();
          await f.edit(layout(false, "left"));
          await f.refreshAfter(await f.save());
          assert.equal(firstPaintedEntry(), anchor);
          assert.match(f.renderer.screen.captureText(), /Reading /u);
          assert.equal(
            f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
            "Keep my place in this conversation",
          );
          assert.deepEqual(f.workspace.session.snapshot, owner);
          await click("Follow live tail");
          assert.match(f.renderer.screen.captureText(), /Live /u);
          assert.match(f.renderer.screen.captureText(), /Captured entry 09/u);
        },
        10,
      );
    }
  },
);
