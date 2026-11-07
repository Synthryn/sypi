import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { baseCommandId } from "../tests/helpers/action-spy.ts";
import { renderView } from "../tests/helpers/react-view.ts";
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
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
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
  const forbidden = (name: string) => (): never => {
    effects++;
    throw new Error(`Library navigation must not call ${name}`);
  };
  const peer = {
    async pageSessionCatalog(query: SessionCatalogQuery, cursor?: string) {
      const started = performance.now();
      assert.ok(journal, "journal is open");
      const result = await journal.pageSessionCatalog(collection, query, cursor);
      pageReadMs.push(performance.now() - started);
      pages.push(result.sessions.map((session) => session.identity.sessionId));
      return result;
    },
    // Every other Library peer operation reads saved text, metadata or filtered views.
    getSessionMetadata: forbidden("getSessionMetadata"),
    updateSessionMetadata: forbidden("updateSessionMetadata"),
    previewRecordedReply: forbidden("previewRecordedReply"),
    pageRecordedMessages: forbidden("pageRecordedMessages"),
    pageRecordedAdmissions: forbidden("pageRecordedAdmissions"),
    searchRecordedMessages: forbidden("searchRecordedMessages"),
    pageFilteredRecordedSessions: forbidden("pageFilteredRecordedSessions"),
  };
  let library: ReturnType<typeof createRecordedSessionLibrary> | undefined;
  let renderer: ReturnType<typeof testRender> | undefined;
  let primary: unknown;
  try {
    journal = await openJournal(join(directory, "journal.sqlite"));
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
    const view = renderView(mounted.source, {
      viewport: { columns: 80, rows: 32 },
    });
    renderer = view;
    const idle = async () => {
      assert.ok((await view.user.idle()).ok);
      await mounted.source.whenIdle();
      assert.ok((await view.user.idle()).ok);
    };
    const pressButton = async (name: string, commandId: string) => {
      const button = view.screen.getByRole("button", { name });
      assert.equal(button.node?.state.disabled ?? false, false, `${name} must be enabled`);
      const started = performance.now();
      const receipt = await view.user.clickTarget(button);
      assert.ok(receipt.ok, `${name} click`);
      assert.equal(receipt.value.pointer?.activated, true, `${name} pointer activation`);
      assert.equal(baseCommandId(receipt.value.command?.commandId), commandId);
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
    await pressButton("Refresh", "library.refresh");

    const expectedPages = Math.ceil(SESSIONS / SESSION_CATALOG_PAGE_SIZE);
    const rendered = (sessionId: string) =>
      view.screen.queryByRole("listitem", { name: rowName(sessionId) }) !== null;
    const press = async (key: "End" | "Home", commandId: string, sessionId: string) => {
      const move = await view.user.keyboard({ key });
      assert.ok(move.ok);
      assert.equal(baseCommandId(move.value.command?.commandId), commandId);
      await idle();
      // The List publishes its active row as its semantic value.
      assert.equal(
        view.screen.getByRole("list", { name: "Recorded identities" }).node?.value,
        rowName(sessionId),
        `${key} makes ${sessionId} the active row`,
      );
    };
    for (let index = 0; index < expectedPages; index++) {
      const current = pages.at(-1);
      assert.ok(current && current.length > 0, `page ${index} has sessions`);
      assert.equal(pages.length, index + 1, `page ${index} was read once`);
      const first = current[0];
      const last = current.at(-1);
      assert.ok(first !== undefined && last !== undefined);
      const earlier = new Set(pages.slice(0, -1).flat());
      assert.ok(current.length > 0, `page ${index} lists sessions`);
      assert.ok(
        current.every((sessionId) => !earlier.has(sessionId)),
        `page ${index} makes progress`,
      );
      // A new page never inherits the previous page's selection.
      assert.equal(selectedLine(), undefined, `page ${index} starts without a selection`);

      // Click an inactive row: keyboard focus must follow the click into the list.
      const clicked = current[1] ?? first;
      const pointer = await view.user.clickTarget(visibleRow(clicked));
      assert.ok(pointer.ok);
      assert.equal(baseCommandId(pointer.value.command?.commandId ?? ""), "library.select");
      await idle();
      assert.match(selectedLine() ?? "", new RegExp(`${clicked} `, "u"));
      // Full pages exceed the native List window, so only key movement can render the tail.
      const windowed = !rendered(last);
      assert.equal(windowed, current.length === SESSION_CATALOG_PAGE_SIZE);
      await press("End", "library.rows.last", last);
      visibleRow(last);
      if (windowed) assert.equal(rendered(first), false, "End scrolls the head out of the window");
      // Focus follows the active row across the window move, so Enter selects it.
      const selectTail = await view.user.keyboard({ key: "Enter" });
      assert.ok(selectTail.ok);
      assert.equal(baseCommandId(selectTail.value.command?.commandId ?? ""), "library.select");
      await idle();
      assert.match(selectedLine() ?? "", new RegExp(`${last} `, "u"));
      await press("Home", "library.rows.first", first);
      visibleRow(first);
      if (windowed) assert.equal(rendered(last), false, "Home scrolls the tail out of the window");
      const selectHead = await view.user.keyboard({ key: "Enter" });
      assert.ok(selectHead.ok);
      assert.equal(baseCommandId(selectHead.value.command?.commandId ?? ""), "library.select");
      await idle();
      assert.match(selectedLine() ?? "", new RegExp(`${first} `, "u"));

      if (index === expectedPages - 1) break;
      await pressButton("Next", "library.next");
    }
    assert.ok((pages.at(-1)?.length ?? 0) < SESSION_CATALOG_PAGE_SIZE, "the last page is short");
    assert.equal(
      view.screen.getByRole("button", { name: "Next" }).node?.state.disabled,
      true,
      "the oldest page disables Next",
    );

    const seen = pages.flat();
    assert.equal(seen.length, SESSIONS, "every admission appears exactly once across pages");
    assert.equal(new Set(seen).size, SESSIONS, "no duplicate identities across pages");
    assert.deepEqual([...seen].toSorted(), [...admitted].toSorted(), "no admission is omitted");
    assert.equal(seen.at(-1), "session-000", "Next reaches the oldest admission");
    assert.equal(pages.length, expectedPages);

    const oldest = pages.at(-1);
    const beforeOldest = pages.at(-2);
    assert.ok(oldest && beforeOldest);
    await pressButton("Previous", "library.previous");
    assert.deepEqual(pages.at(-1), beforeOldest, "Previous restores the same page");
    assert.equal(selectedLine(), undefined);
    await pressButton("Next", "library.next");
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
  } catch (error) {
    primary = error;
  }
  // Each owned resource is released even when the workload or an earlier release fails.
  const failures: unknown[] = [];
  const release = async (step: () => unknown) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  await release(() => {
    if (renderer) assert.equal(renderer.dispose().ok, true);
  });
  await release(() => library?.dispose());
  await release(() => journal?.close());
  await release(() => rmSync(directory, { recursive: true, force: true }));
  if (primary !== undefined) throw primary;
  if (failures.length > 0) throw new AggregateError(failures, "navigation cleanup failed");
});
