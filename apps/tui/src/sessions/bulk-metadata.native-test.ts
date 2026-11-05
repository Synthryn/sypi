import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComponentTestRenderer } from "@sytui/testing";
import { dispatchRefused, mountedAction, mountView } from "../../../../tests/helpers/action-spy.ts";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { UIActionContext } from "sytui";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogQuery,
  type SessionMetadataValues,
} from "../../../../packages/protocol/src/session-catalog.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import {
  createBulkSessionMetadata,
  type BulkSessionMetadataContext,
  type BulkSessionMetadataView,
} from "./bulk-metadata.tsx";
import {
  createRecordedSessionLibrary,
  type RecordedLibraryContext,
  type RecordedSessionLibrary,
  type RecordedLibraryPendingMetadata,
} from "./library.tsx";

const collection = {
  runtimeId: "bulk-runtime",
  historyId: "bulk-history",
  clientId: "original-client",
};
const identity = (sessionId: string) => ({
  runtimeId: collection.runtimeId,
  historyId: collection.historyId,
  sessionId,
});
async function seed(journal: PrivateJournal, count: number) {
  for (let index = 0; index < count; index++) {
    const scope = {
      identity: identity(`session-${String(index).padStart(2, "0")}`),
      clientId: collection.clientId,
      submissionId: "saved",
      profileId: "stored-profile",
    };
    await journal.admit({ scope, payload: { text: "must not submit or replay" } });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "retained original" },
    });
  }
}
function actionFor(
  renderer: ComponentTestRenderer<null>,
  label: string,
  commandId: string,
): UIActionContext {
  const nodeId = renderer.screen.getByRole("button", { name: label }).nodeId;
  assert.ok(nodeId);
  return { nodeId, actionId: commandId, commandId, inputRoute: "pointer" };
}

void test("bulk session flags preserve exact selection and report partial outcomes without replay", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-bulk-partial-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  let renderer: ComponentTestRenderer<null> | undefined;
  let view: BulkSessionMetadataView | undefined;
  try {
    await seed(journal, 3);
    for (let index = 0; index < 3; index++)
      await journal.updateSessionMetadata(collection, identity(`session-0${index}`), "0", {
        title: ["A first", "B second", "C third"][index] ?? "fixture",
        pinned: false,
        archived: false,
      });
    const rows = (
      await journal.pageSessionCatalog(collection, {
        ...DEFAULT_SESSION_CATALOG_QUERY,
        order: "title",
      })
    ).sessions;
    const before = await journal.lastSequence();
    const calls: string[] = [];
    let inject = true;
    const pending = new Map<string, RecordedLibraryPendingMetadata>();
    const context: BulkSessionMetadataContext = {
      connectionId: "bulk-source",
      profileId: "current",
      generation: 1,
      connected: true,
      open: true,
    };
    view = createBulkSessionMetadata({
      rows,
      pending,
      getContext: () => context,
      onClose() {},
      peer: {
        getSessionMetadata: (sessionId) =>
          journal.getSessionMetadata(collection, identity(sessionId)),
        async updateSessionMetadata(sessionId, revision, values) {
          calls.push(sessionId);
          if (inject && sessionId === "session-01")
            await journal.updateSessionMetadata(collection, identity(sessionId), revision, {
              title: "Other editor",
              pinned: false,
              archived: false,
            });
          const result = await journal.updateSessionMetadata(
            collection,
            identity(sessionId),
            revision,
            values,
          );
          if (inject && sessionId === "session-02") {
            inject = false;
            throw new Error("lost reply after actual commit");
          }
          return result;
        },
      },
    });
    const active = view;
    renderer = renderView(active.source, { viewport: { columns: 80, rows: 24 } });
    const surface = renderer;
    async function click(role: "button" | "menuitem", name: string) {
      assert.ok((await surface.user.clickTarget(surface.screen.getByRole(role, { name }))).ok);
      await active.source.whenIdle();
      assert.ok((await surface.user.idle()).ok);
    }
    assert.equal(
      surface.screen.getByRole("button", { name: "Pin selected" }).node?.state.disabled,
      true,
    );
    await click("menuitem", "A first");
    await click("menuitem", "B second");
    assert.equal(
      surface.screen.getByRole("menuitem", { name: "B second" }).node?.state.checked,
      true,
    );
    assert.ok((await surface.user.keyboard({ key: "Enter" })).ok);
    await surface.user.idle();
    assert.equal(
      surface.screen.getByRole("menuitem", { name: "B second" }).node?.state.checked,
      false,
    );
    // Keyboard toggles the focused checkbox; restore it before the explicit batch.
    await click("button", "Select page");
    assert.equal(calls.length, 0);
    await click("button", "Pin selected");
    await waitForNativeWorkspace(
      active.source,
      surface,
      () =>
        calls.length === 3 &&
        surface.screen.getByRole("button", { name: "Read back selected" }).node?.state.disabled ===
          false,
      "partial bulk result",
    );
    assert.deepEqual(calls, ["session-00", "session-01", "session-02"]);
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-00")))?.pinned,
      true,
    );
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-01")))?.pinned,
      false,
    );
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-02")))?.pinned,
      true,
    );
    assert.equal(pending.size, 1);
    assert.equal(
      surface.screen.getByRole("button", { name: "Pin selected" }).node?.state.disabled,
      true,
    );
    await click("button", "Read back selected");
    await waitForNativeWorkspace(
      active.source,
      surface,
      () =>
        surface.screen.getByRole("button", { name: "Pin selected" }).node?.state.disabled === false,
      "explicit current-value reconciliation",
    );
    assert.equal(pending.size, 0);
    await click("button", "Pin selected");
    await waitForNativeWorkspace(
      active.source,
      surface,
      () =>
        calls.length === 5 &&
        surface.screen.getByRole("button", { name: "Pin selected" }).node?.state.disabled === true,
      "remaining-only bulk follow-up",
    );
    assert.deepEqual(calls, ["session-00", "session-01", "session-02", "session-01", "session-02"]);
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-01")))?.title,
      "Other editor",
    );
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-01")))?.pinned,
      true,
    );
    assert.equal(await journal.lastSequence(), before);
  } finally {
    if (renderer) assert.ok(renderer.dispose().ok);
    view?.dispose();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("Library bulk selection is page scoped and late operations cannot affect replacement context", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-bulk-context-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  let renderer: ComponentTestRenderer<null> | undefined;
  let library: RecordedSessionLibrary | undefined;
  try {
    await seed(journal, 35);
    let context: RecordedLibraryContext = {
      connectionId: "bulk-source",
      profileId: "current",
      generation: 1,
      connected: true,
    };
    let waitAfterCommit = false;
    const gate: { committed?: () => void; release?: () => void } = {};
    const calls: string[] = [];
    const peer = {
      pageSessionCatalog: (query: SessionCatalogQuery, cursor?: string) =>
        journal.pageSessionCatalog(collection, query, cursor),
      getSessionMetadata: (sessionId: string) =>
        journal.getSessionMetadata(collection, identity(sessionId)),
      async updateSessionMetadata(
        sessionId: string,
        revision: string,
        values: SessionMetadataValues,
      ) {
        calls.push(sessionId);
        const result = await journal.updateSessionMetadata(
          collection,
          identity(sessionId),
          revision,
          values,
        );
        if (waitAfterCommit) {
          waitAfterCommit = false;
          gate.committed?.();
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        }
        return result;
      },
    };
    library = createRecordedSessionLibrary(context, peer, () => {});
    const active = library;
    const mounted = mountView(active.source, { viewport: { columns: 80, rows: 24 } });
    renderer = mounted.renderer;
    const registry = mounted.registry;
    const surface = renderer;
    async function click(role: "button" | "menuitem", name: string) {
      assert.ok((await surface.user.clickTarget(surface.screen.getByRole(role, { name }))).ok);
      await active.source.whenIdle();
      assert.ok((await surface.user.idle()).ok);
    }
    await click("button", "Refresh");
    await waitForNativeWorkspace(
      active.source,
      surface,
      () =>
        surface.screen.getByRole("button", { name: "Select sessions" }).node?.state.disabled ===
        false,
      "real current page",
    );
    await click("button", "Select sessions");
    await click("button", "Select page");
    // Bulk mode unmounts the single-session details control, so nothing can open it.
    assert.equal(surface.screen.queryByRole("button", { name: "Session details" }), null);
    const oldRow = surface.screen.getByRole("menuitem", { name: "session-34" }).nodeId;
    assert.ok(oldRow);
    const staleToggle = mountedAction(registry, "bulkMetadata.row.0");
    const stale: UIActionContext = {
      nodeId: oldRow,
      commandId: "bulkMetadata.row.0",
      actionId: "stale-row",
      inputRoute: "pointer",
    };
    await click("button", "Back to library");
    await click("button", "Next");
    await waitForNativeWorkspace(
      active.source,
      surface,
      () =>
        surface.screen.getByRole("button", { name: "Next" }).node?.state.disabled === true &&
        surface.screen.getByRole("button", { name: "Select sessions" }).node?.state.disabled ===
          false,
      "second bounded page",
    );
    await click("button", "Select sessions");
    assert.equal(
      surface.screen.getByRole("button", { name: "Pin selected" }).node?.state.disabled,
      true,
    );
    await dispatchRefused(
      () => staleToggle(stale),
      () => calls,
    );
    await active.source.whenIdle();
    assert.ok((await surface.user.idle()).ok);
    assert.equal(
      surface.screen.getByRole("button", { name: "Pin selected" }).node?.state.disabled,
      true,
    );
    await click("button", "Select page");
    waitAfterCommit = true;
    const firstCommitted = new Promise<void>((resolve) => {
      gate.committed = resolve;
    });
    const pin = mountedAction(registry, "bulkMetadata.pin");
    const applying = pin(actionFor(surface, "Pin selected", "bulkMetadata.pin"));
    await firstCommitted;
    await surface.user.idle();
    await click("button", "Cancel remaining");
    gate.release?.();
    await applying;
    await waitForNativeWorkspace(
      active.source,
      surface,
      () =>
        surface.screen.getByRole("button", { name: "Archive selected" }).node?.state.disabled ===
        false,
      "cancelled remainder remains explicit",
    );
    assert.deepEqual(calls, ["session-02"]);
    waitAfterCommit = true;
    const secondCommitted = new Promise<void>((resolve) => {
      gate.committed = resolve;
    });
    const archive = mountedAction(registry, "bulkMetadata.archive");
    const archiving = archive(actionFor(surface, "Archive selected", "bulkMetadata.archive"));
    await secondCommitted;
    context = { ...context, profileId: "replacement", generation: 2 };
    active.updateContext(context, peer);
    gate.release?.();
    await archiving;
    assert.deepEqual(calls, ["session-02", "session-01"]);
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-02")))?.pinned,
      true,
    );
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-02")))?.archived,
      false,
    );
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-01")))?.archived,
      true,
    );
    assert.equal(
      (await journal.getSessionMetadata(collection, identity("session-00")))?.archived,
      false,
    );
  } finally {
    if (renderer) assert.ok(renderer.dispose().ok);
    library?.dispose();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
