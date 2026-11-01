import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { testRender } from "@sytui/testing";
import {
  SESSION_CATALOG_PAGE_SIZE,
  type SessionCatalogQuery,
} from "../packages/protocol/src/session-catalog.ts";
import { openJournal } from "../packages/runtime/src/storage/journal.ts";
import {
  createRecordedSessionLibrary,
  type RecordedLibraryContext,
} from "../apps/tui/src/sessions/library.tsx";

// Repeatable Alpha qualification for browsing roughly 300 saved sessions through the native
// Library. Timings are a bounded sample of this fixture, not a latency budget.
const SESSIONS = 300;
const collection = {
  runtimeId: "recorded-runtime",
  historyId: "recorded-history",
  clientId: "navigation-client",
};
const identity = (sessionId: string) => ({
  runtimeId: collection.runtimeId,
  historyId: collection.historyId,
  sessionId,
});
const rowName = (sessionId: string) =>
  `${collection.runtimeId} / ${collection.historyId} / ${sessionId}`;

void test("user navigates three hundred saved sessions through native Library pages", async (t) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-navigation-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const context: RecordedLibraryContext = Object.freeze({
    connectionId: "navigation-ui",
    profileId: "profile-a",
    generation: 1,
    connected: true,
  });
  const pageReadMs: number[] = [];
  const navigationMs: number[] = [];
  const pages: string[][] = [];
  let effects = 0;
  const forbidden = (name: string) => () => {
    effects++;
    throw new Error(`Library navigation must not call ${name}`);
  };
  const peer = {
    async pageSessionCatalog(query: SessionCatalogQuery, cursor?: string) {
      const started = performance.now();
      const result = await journal.pageSessionCatalog(collection, query, cursor);
      pageReadMs.push(performance.now() - started);
      pages.push(result.sessions.map((session) => session.identity.sessionId));
      return result;
    },
    openWorkspace: forbidden("openWorkspace"),
    selectProfile: forbidden("selectProfile"),
    getSessionOriginal: forbidden("getSessionOriginal"),
    stopSession: forbidden("stopSession"),
    readRecordedReply: forbidden("readRecordedReply"),
  };
  let library: ReturnType<typeof createRecordedSessionLibrary> | undefined;
  let renderer: ReturnType<typeof testRender> | undefined;
  try {
    const admitted: string[] = [];
    for (let index = 0; index < SESSIONS; index++) {
      const sessionId = `session-${String(index).padStart(3, "0")}`;
      await journal.admit({
        scope: {
          identity: identity(sessionId),
          clientId: collection.clientId,
          submissionId: `submission-${sessionId}`,
        },
        payload: { text: "saved request text that navigation must not fetch" },
      });
      admitted.push(sessionId);
    }
    const sequence = await journal.lastSequence();

    const mounted = createRecordedSessionLibrary(context, peer, () => {});
    library = mounted;
    const view = testRender(mounted.source, {
      viewport: { columns: 80, rows: 32 },
      actions: mounted.actions,
    });
    renderer = view;
    const idle = async () => {
      assert.ok((await view.user.idle()).ok);
      await mounted.source.whenIdle();
      assert.ok((await view.user.idle()).ok);
    };
    const press = async (name: string, commandId: string) => {
      const button = view.screen.getByRole("button", { name });
      assert.equal(button.node?.state.disabled ?? false, false, `${name} must be enabled`);
      const started = performance.now();
      const receipt = await view.user.clickTarget(button);
      assert.ok(receipt.ok, `${name} click`);
      assert.equal(receipt.value.pointer?.activated, true, `${name} pointer activation`);
      assert.equal(receipt.value.command?.commandId, commandId);
      await idle();
      navigationMs.push(performance.now() - started);
    };
    const selectedLine = () =>
      view.screen
        .captureText()
        .split("\n")
        .find((line) => line.includes("Selected identity:"));
    const visibleRow = (sessionId: string) => {
      const row = view.screen.getByRole("listitem", { name: rowName(sessionId) });
      const bounds = row.node?.bounds;
      assert.ok(
        bounds &&
          bounds.width > 0 &&
          bounds.row >= 0 &&
          bounds.row + bounds.height <= view.frame.rows,
        `${sessionId} is a visible native row`,
      );
      return row;
    };

    assert.equal(view.native.acknowledgement.accepted, true);
    assert.equal(pages.length, 0, "mounting must not page in the background");
    await press("Refresh", "library.refresh");

    for (let index = 0; ; index++) {
      const current = pages.at(-1);
      assert.ok(current && current.length > 0, `page ${index} has sessions`);
      const first = current[0];
      const last = current.at(-1);
      assert.ok(first !== undefined && last !== undefined);
      // A new page never inherits the previous page's selection.
      assert.equal(selectedLine(), undefined, `page ${index} starts without a selection`);

      const pointer = await view.user.clickTarget(visibleRow(first));
      assert.ok(pointer.ok);
      assert.match(pointer.value.command?.commandId ?? "", /^library\.select(?:@|$)/u);
      await idle();
      assert.match(selectedLine() ?? "", new RegExp(`${first} `, "u"));
      assert.equal(view.screen.queryFocused(), visibleRow(first).nodeId);

      const end = await view.user.keyboard({ key: "End" });
      assert.ok(end.ok);
      assert.equal(end.value.command?.commandId, "selection.last");
      await idle();
      // The native List renders a window; End must scroll the page tail into it.
      const tail = await view.user.clickTarget(visibleRow(last));
      assert.ok(tail.ok);
      assert.match(tail.value.command?.commandId ?? "", /^library\.select(?:@|$)/u);
      await idle();
      assert.match(selectedLine() ?? "", new RegExp(`${last} `, "u"), "End reaches the page tail");
      const home = await view.user.keyboard({ key: "Home" });
      assert.ok(home.ok);
      assert.equal(home.value.command?.commandId, "selection.first");
      await idle();
      assert.ok(visibleRow(first).node?.bounds, "Home returns the page head to the window");

      if (current.length < SESSION_CATALOG_PAGE_SIZE) {
        assert.equal(
          view.screen.getByRole("button", { name: "Next" }).node?.state.disabled,
          true,
          "the oldest page disables Next",
        );
        break;
      }
      await press("Next", "library.next");
    }

    const seen = pages.flat();
    assert.equal(seen.length, SESSIONS, "every admission appears exactly once across pages");
    assert.equal(new Set(seen).size, SESSIONS, "no duplicate identities across pages");
    assert.deepEqual([...seen].toSorted(), [...admitted].toSorted(), "no admission is omitted");
    assert.equal(seen.at(-1), "session-000", "Next reaches the oldest admission");
    assert.equal(pages.length, Math.ceil(SESSIONS / SESSION_CATALOG_PAGE_SIZE));

    const oldest = pages.at(-1);
    const beforeOldest = pages.at(-2);
    assert.ok(oldest && beforeOldest);
    await press("Previous", "library.previous");
    assert.deepEqual(pages.at(-1), beforeOldest, "Previous restores the same page");
    assert.equal(selectedLine(), undefined);
    await press("Next", "library.next");
    assert.deepEqual(pages.at(-1), oldest, "Next returns to the same oldest page");

    assert.equal(effects, 0, "navigation reads only catalog pages");
    assert.equal(await journal.lastSequence(), sequence, "navigation writes nothing");

    const memory = process.memoryUsage();
    t.diagnostic(
      JSON.stringify({
        type: "sypi.session-navigation.sample",
        sessions: SESSIONS,
        pages: pages.length,
        viewport: "80x32",
        pageReadMs: pageReadMs.map((value) => Number(value.toFixed(3))),
        settledNavigationMs: navigationMs.map((value) => Number(value.toFixed(3))),
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        // Process-scope peak RSS of this test process only, not a process-tree measurement.
        processPeakRssKiB: process.resourceUsage().maxRSS,
        heapUsedBytes: memory.heapUsed,
      }),
    );
  } finally {
    try {
      if (renderer) assert.equal(renderer.dispose().ok, true);
    } finally {
      library?.dispose();
      await journal.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
