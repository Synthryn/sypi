import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UIActionContext } from "sytui";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { sessionCatalogFixture } from "../../../../tests/helpers/session-catalog.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type {
  SessionCatalogQuery,
  SessionMetadataValues,
} from "../../../../packages/protocol/src/session-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { UIActionHandler, UIActionRegistry } from "@sytui/jsx";
import {
  baseCommandId,
  dispatchRefused,
  keyboardContext,
  liveCommandId,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import type { RemoteRecordedSessionPage } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RecordedReplyPreview } from "../../../../packages/runtime/src/sessions/recorded-reply.ts";
import { parseRecordedAdmissionPage } from "../../../../packages/runtime/src/sessions/recorded-admissions.ts";
import { parseRecordedMessageSearchPage } from "../../../../packages/runtime/src/sessions/recorded-message-search.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import {
  createRecordedSessionLibrary,
  type RecordedLibraryContext,
  type RecordedLibraryState,
  type RecordedSessionLibrary,
} from "./library.tsx";

const identity = (id: string) => ({
  runtimeId: "recorded-runtime",
  historyId: "recorded-history",
  sessionId: id,
});
const page = (id: string, nextCursor: string | null = null): RemoteRecordedSessionPage => ({
  sessions: [identity(id)],
  nextCursor,
  truncated: false,
});
const replyPreview = (
  selected: EventHistoryIdentity,
  text: string | null,
  overrides: Partial<RecordedReplyPreview> = {},
): RecordedReplyPreview => ({
  identity: selected,
  status: text === null ? "unavailable" : "available",
  submissionId: text === null ? null : "saved-submission",
  profileId: text === null ? null : "stored-profile",
  admissionSequence: text === null ? null : "17",
  text,
  truncated: false,
  ...overrides,
});

/**
 * Renders `view` with refresh/next/previous started without being awaited, as a press does not wait
 * for the read it starts. `awaited` returns the same command's handler for tests that wait.
 */
function renderDetached(
  view: Parameters<typeof renderViewSpied>[0],
  options: Parameters<typeof renderViewSpied>[1],
) {
  const detached = new Set(["library.refresh", "library.next", "library.previous"]);
  const raw = new Map<string, UIActionHandler>();
  const spied = renderViewSpied(view, options, (commandId, handler) => {
    raw.set(commandId, handler);
    return detached.has(baseCommandId(commandId) ?? commandId)
      ? (context) => {
          void handler(context);
        }
      : handler;
  });
  return {
    ...spied,
    awaited: (baseId: string) => {
      const commandId = liveCommandId(spied.registry, baseId);
      if (!spied.registry.getHandler(commandId))
        throw new Error(`no mounted handler for ${baseId}`);
      const handler = raw.get(commandId);
      if (!handler) throw new Error(`no handler for ${commandId}`);
      return (context = keyboardContext(commandId)) => handler(context);
    },
  };
}
void test("recorded React graph repeatedly mounts, resizes and retires child routes", async () => {
  let catalogs = 0;
  for (let mount = 0; mount < 2; mount++) {
    const library = createRecordedSessionLibrary(
      { connectionId: "connection", profileId: "current", generation: mount, connected: true },
      {
        async pageSessionCatalog() {
          catalogs++;
          return sessionCatalogFixture(page("retained"));
        },
      },
      () => {},
    );
    const renderer = renderView(library.source, { viewport: { columns: 80, rows: 24 } });
    async function idle() {
      await renderer.user.idle();
      await library.source.whenIdle();
    }
    const { click } = createNativeJourney(renderer, idle);
    try {
      await click("button", "Refresh");
      await click("listitem", "recorded-runtime / recorded-history / retained");
      for (let reopen = 0; reopen < 2; reopen++) {
        for (const [route, heading] of [
          ["Read messages", "This admission's saved messages"],
          ["Choose saved admission", "Canonical saved admissions"],
          ["Search saved messages", "Search saved messages"],
          ["Filter recorded sessions", "Filter saved sessions"],
        ] as const) {
          await click("button", route);
          assert.ok(renderer.screen.captureText().includes(heading));
          assert.ok((await renderer.user.resize({ columns: 60, rows: 18 })).ok);
          await idle();
          await click("button", "Close");
          assert.ok((await renderer.user.resize({ columns: 80, rows: 24 })).ok);
          await idle();
          assert.match(renderer.screen.captureText(), /Selected identity:.*retained/u);
          assert.equal(catalogs, mount + 1, "child close and resize retain the existing page");
        }
      }
    } finally {
      renderer.dispose();
      library.dispose();
      library.dispose();
    }
  }
});

void test("Library message search returns to its retained recorded selection", async () => {
  for (const columns of [80, 40]) {
    const stored = identity("older");
    let catalogs = 0;
    const searches: string[] = [];
    const reads: unknown[] = [];
    const library = createRecordedSessionLibrary(
      { connectionId: "connection", profileId: "current", generation: 1, connected: true },
      {
        async pageSessionCatalog() {
          catalogs++;
          return sessionCatalogFixture(page("selected"));
        },
        async searchRecordedMessages(query) {
          searches.push(query);
          const parsed = parseRecordedMessageSearchPage(
            JSON.parse(
              JSON.stringify({
                scope: { runtimeId: stored.runtimeId, historyId: stored.historyId },
                query,
                cursor: "search-cut",
                nextCursor: null,
                hits: [
                  {
                    identity: stored,
                    submissionId: "saved-7",
                    profileId: "profile-7",
                    admissionSequence: "7",
                    messageSequence: "8",
                    kind: "assistant-message",
                    excerpt: "needle in older admission",
                    excerptTruncated: false,
                  },
                ],
              }),
            ),
          );
          assert.ok(parsed);
          return parsed;
        },
        async pageRecordedMessages(requestIdentity, selection) {
          reads.push({ identity: requestIdentity, selection });
          return {
            identity: stored,
            status: "available",
            submissionId: "saved-7",
            profileId: "profile-7",
            admissionSequence: "7",
            cursor: "text-cut",
            nextCursor: null,
            messages: [
              {
                kind: "assistant-message",
                sequence: "8",
                offset: 0,
                text: "EXACT OLDER needle",
                final: true,
              },
            ],
          };
        },
      },
      () => {},
    );
    const renderer = renderView(library.source, { viewport: { columns, rows: 24 } });
    async function idle() {
      await renderer.user.idle();
      await library.source.whenIdle();
    }
    const { click } = createNativeJourney(renderer, idle);
    try {
      await click("button", "Refresh");
      await click("textbox", "Search session titles");
      assert.ok((await renderer.user.fill("selected")).ok);
      await idle();
      await click("button", "Refresh");
      await click("listitem", "recorded-runtime / recorded-history / selected");
      await click("button", "Search saved messages");
      assert.deepEqual(searches, []);
      await click("textbox", "Saved text query");
      assert.ok((await renderer.user.fill("needle")).ok);
      await idle();
      assert.deepEqual(searches, []);
      await click("button", "Search");
      await click("listitem", "older · assistant-message · 8");
      renderer.screen.getByText(/Admission: 7/u);
      await click("button", "Read selected");
      assert.deepEqual(reads, []);
      await click("button", "Load");
      assert.deepEqual(reads, [{ identity: stored, selection: { submissionId: "saved-7" } }]);
      renderer.screen.getByText("EXACT OLDER needle");
      assert.ok(renderer.native.applied.nativeFrame);
      await click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Saved text query" }).node?.value,
        "needle",
      );
      await click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Search session titles" }).node?.value,
        "selected",
      );
      assert.ok(renderer.screen.getByRole("button", { name: "Read messages" }));
      // Browse plus the explicit title search; closing child views refetches nothing.
      assert.equal(catalogs, 2);
      assert.deepEqual(searches, ["needle"]);
    } finally {
      renderer.dispose();
      library.dispose();
    }
  }
  const unsupported = createRecordedSessionLibrary(
    { connectionId: "connection", profileId: "current", generation: 1, connected: true },
    {},
    () => {},
  );
  const renderer = renderView(unsupported.source, { viewport: { columns: 40, rows: 24 } });
  try {
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Search saved messages" }),
        )
      ).ok,
    );
    await renderer.user.idle();
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Saved text query" }),
        )
      ).ok,
    );
    assert.ok((await renderer.user.fill("needle")).ok);
    await renderer.user.idle();
    assert.ok(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Search" }))).ok,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /unsupported/u);
  } finally {
    renderer.dispose();
    unsupported.dispose();
  }
});

void test("Library chooses an older admission and returns without refetching metadata", async () => {
  const stored = identity("chosen-session");
  const metadata: (string | undefined)[] = [];
  const texts: ({ submissionId: string; cursor?: string } | undefined)[] = [];
  let catalogs = 0;
  let previews = 0;
  const library = createRecordedSessionLibrary(
    { connectionId: "connection", profileId: "current", generation: 1, connected: true },
    {
      async pageSessionCatalog() {
        catalogs++;
        return sessionCatalogFixture(page("chosen-session"));
      },
      async previewRecordedReply() {
        previews++;
        return replyPreview(stored, "latest");
      },
      async pageRecordedAdmissions(requestIdentity, cursor) {
        assert.deepEqual(requestIdentity, stored);
        metadata.push(cursor);
        const parsed = parseRecordedAdmissionPage(
          JSON.parse(
            JSON.stringify({
              identity: stored,
              cursor: cursor ?? "first-cut",
              nextCursor: cursor === "older-cut" ? null : "older-cut",
              metadataTiming: "current-records",
              admissions: (cursor === "older-cut" ? ["11", "7"] : ["19"]).map((sequence) => ({
                submissionId: `saved-${sequence}`,
                profileId: `profile-${sequence}`,
                admissionSequence: sequence,
                completion: "completed",
              })),
            }),
          ),
        );
        assert.ok(parsed);
        return parsed;
      },
      async pageRecordedMessages(requestIdentity, selection) {
        assert.deepEqual(requestIdentity, stored);
        texts.push(selection);
        return {
          identity: stored,
          status: "available" as const,
          submissionId: "saved-7",
          profileId: "profile-7",
          admissionSequence: "7",
          messages: [
            {
              kind: "assistant-message" as const,
              sequence: "8",
              offset: 0,
              text: "OLDER-VERIFIED-MESSAGE",
              final: true,
            },
          ],
          cursor: "text-cut",
          nextCursor: null,
        };
      },
    },
    () => {},
  );
  const renderer = renderView(library.source, { viewport: { columns: 80, rows: 24 } });
  async function idle() {
    await renderer.user.idle();
    await library.source.whenIdle();
  }
  const { click } = createNativeJourney(renderer, idle);
  try {
    await click("button", "Refresh");
    await click("textbox", "Search session titles");
    assert.ok((await renderer.user.fill("chosen")).ok);
    await idle();
    await click("button", "Refresh");
    await click("listitem", "recorded-runtime / recorded-history / chosen-session");
    await click("button", "Choose saved admission");
    assert.deepEqual(metadata, []);
    assert.deepEqual(texts, []);
    await click("button", "Refresh");
    await click("button", "Next");
    const older = await click("listitem", "Admission 11 · completed · profile-11");
    assert.equal(older.command?.inputRoute, "pointer");
    renderer.screen.getByText("Submission: saved-11");
    const row = renderer.screen.getByRole("listitem", {
      name: "Admission 11 · completed · profile-11",
    });
    for (let step = 0; step < 16 && renderer.screen.queryFocused() !== row.nodeId; step++)
      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    assert.equal(renderer.screen.queryFocused(), row.nodeId);
    const end = await renderer.user.keyboard({ key: "End" });
    assert.ok(end.ok);
    assert.equal(baseCommandId(end.value.command?.commandId), "recordedAdmissions.last");
    await idle();
    renderer.screen.getByText("Submission: saved-7");
    await click("button", "Read selected");
    assert.deepEqual(texts, []);
    await click("button", "Load");
    assert.deepEqual(texts, [{ submissionId: "saved-7" }]);
    renderer.screen.getByText("OLDER-VERIFIED-MESSAGE");
    await click("button", "Close");
    renderer.screen.getByText("Submission: saved-7");
    assert.deepEqual(metadata, [undefined, "older-cut"]);
    await click("button", "Back");
    assert.deepEqual(metadata, [undefined, "older-cut", "first-cut"]);
    await click("button", "Close");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Search session titles" }).node?.value,
      "chosen",
    );
    assert.ok(renderer.screen.getByRole("button", { name: "Choose saved admission" }));
    // Browse plus the explicit title search; closing child views refetches nothing.
    assert.equal(catalogs, 2);
    assert.equal(previews, 0);
    assert.equal(texts.length, 1);
  } finally {
    renderer.dispose();
    library.dispose();
  }
});

void test("user browses recorded identity pages without replay or stale publication", async () => {
  const context: RecordedLibraryContext = {
    connectionId: "private-connection",
    profileId: "profile-one",
    generation: 1,
    connected: true,
  };
  const requests: {
    cursor: string | undefined;
    resolve: (page: RemoteRecordedSessionPage) => void;
    reject: (cause: Error) => void;
  }[] = [];
  let effects = 0;
  let closes = 0;
  const peer = {
    pageSessionCatalog(_query: SessionCatalogQuery, cursor?: string) {
      return new Promise<RemoteRecordedSessionPage>((resolve, reject) =>
        requests.push({ cursor, resolve, reject }),
      ).then(sessionCatalogFixture);
    },
    async openWorkspace() {
      effects++;
      throw new Error("must not attach");
    },
    async selectProfile() {
      effects++;
      throw new Error("must not change active profile");
    },
    async getSessionOriginal() {
      effects++;
      throw new Error("must not read originals");
    },
    async stopSession() {
      effects++;
      throw new Error("must not change active run");
    },
  };
  const library = createRecordedSessionLibrary(context, peer, () => closes++);
  const { renderer, awaited } = renderDetached(library.source, {
    viewport: { columns: 100, rows: 24 },
  });
  async function idle() {
    await renderer.user.idle();
    await library.source.whenIdle();
  }
  async function click(name: string, commandId: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    assert.equal(baseCommandId(receipt.value.command?.commandId), commandId);
    await idle();
  }
  async function settle(index: number, result: RemoteRecordedSessionPage) {
    const request = requests[index];
    assert.ok(request);
    request.resolve(result);
    await idle();
  }
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(requests.length, 0, "mount must not page in the background");
    await click("Refresh", "library.refresh");
    assert.equal(requests.length, 1);
    const firstRequest = requests[0];
    assert.ok(firstRequest);
    assert.equal(firstRequest.cursor, undefined);
    assert.match(renderer.screen.captureText(), /Loading recorded identities/u);
    await settle(0, page("first", "second-cursor"));
    assert.match(renderer.screen.captureText(), /recorded-runtime \/ recorded-history \/ first/u);
    const option = renderer.screen.getByRole("listitem", {
      name: "recorded-runtime / recorded-history / first",
    });
    const selection = await renderer.user.clickTarget(option);
    assert.ok(selection.ok);
    assert.equal(baseCommandId(selection.value.command?.commandId), "library.select");
    await idle();
    assert.match(renderer.screen.captureText(), /Selected identity:.*first/u);
    const focus = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Next" }),
    );
    assert.ok(focus.ok);
    await idle();
    const nextRequest = requests[1];
    assert.ok(nextRequest);
    assert.equal(nextRequest.cursor, "second-cursor");
    await settle(1, page("second"));
    await click("Previous", "library.previous");
    const previousRequest = requests[2];
    assert.ok(previousRequest);
    assert.equal(previousRequest.cursor, undefined);
    await settle(2, page("first", "second-cursor"));
    await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "Search session titles" }),
    );
    const filled = await renderer.user.fill("second");
    assert.ok(filled.ok);
    await idle();
    assert.equal(
      renderer.screen.queryByRole("listitem", {
        name: "recorded-runtime / recorded-history / first",
      }),
      null,
    );
    assert.equal(requests.length, 3, "drafting a title query must not submit it");
    await renderer.user.fill("");
    await idle();
    await click("Refresh", "library.refresh");
    await settle(3, {
      sessions: Array.from({ length: 70 }, (_, index) => identity(`bounded-${index}`)),
      nextCursor: "more",
      truncated: true,
    });
    const firstBounded = await renderer.user.clickTarget(
      renderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / bounded-0",
      }),
    );
    assert.ok(firstBounded.ok);
    assert.equal(firstBounded.value.pointer?.activated, true);
    assert.equal(baseCommandId(firstBounded.value.command?.commandId), "library.select");
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / bounded-0",
      }).nodeId,
    );
    const end = await renderer.user.keyboard({ key: "End" });
    assert.ok(end.ok);
    assert.equal(baseCommandId(end.value.command?.commandId), "library.rows.last");
    await idle();
    const lastBounded = renderer.screen.getByRole("listitem", {
      name: "recorded-runtime / recorded-history / bounded-31",
    });
    assert.ok(lastBounded.node?.bounds);
    const lastSelection = await renderer.user.clickTarget(lastBounded);
    assert.ok(lastSelection.ok);
    await idle();
    assert.match(renderer.screen.captureText(), /Selected identity:.*bounded-31/u);
    assert.equal(
      renderer.screen.queryByRole("listitem", {
        name: "recorded-runtime / recorded-history / bounded-32",
      }),
      null,
    );

    // Caller context changes cancel publication, not the already-sent read.
    await click("Refresh", "library.refresh");
    library.updateContext({ ...context, profileId: "profile-two", generation: 2 }, peer);
    await settle(4, page("stale-profile"));
    assert.doesNotMatch(renderer.screen.captureText(), /stale-profile/u);
    await click("Refresh", "library.refresh");
    library.updateContext({ ...context, connectionId: "new-connection", generation: 3 }, peer);
    await settle(5, page("stale-connection"));
    assert.doesNotMatch(renderer.screen.captureText(), /stale-connection/u);
    await click("Refresh", "library.refresh");
    library.updateContext({ ...context, connected: false }, peer);
    await settle(6, page("stale-disconnected"));
    assert.match(renderer.screen.captureText(), /unavailable/u);
    assert.doesNotMatch(renderer.screen.captureText(), /stale-disconnected/u);
    const beforeReconnect = requests.length;
    library.updateContext(context, peer);
    await idle();
    assert.equal(requests.length, beforeReconnect, "reconnect must not auto-refresh");
    await click("Refresh", "library.refresh");
    const failingRequest = requests[7];
    assert.ok(failingRequest);
    failingRequest.reject(new Error("private backend diagnostic must not leak"));
    await idle();
    assert.match(renderer.screen.captureText(), /could not be loaded/u);
    assert.doesNotMatch(renderer.screen.captureText(), /private backend diagnostic/u);
    await click("Refresh", "library.refresh");
    await settle(8, { sessions: [], nextCursor: null, truncated: false });
    assert.equal(renderer.screen.queryByRole("listitem", { name: /recorded-runtime/u }), null);

    // More than 64 forward pages cannot accumulate an unbounded back stack.
    const restart = awaited("library.refresh")();
    const restartRequest = requests[requests.length - 1];
    assert.ok(restartRequest);
    restartRequest.resolve(page("bounded-navigation", "more"));
    await restart;
    for (let index = 0; index < 66; index++) {
      const pending = awaited("library.next")();
      const request: (typeof requests)[number] | undefined = requests[requests.length - 1];
      assert.ok(request);
      request.resolve(page(`navigation-${index}`, "more"));
      await pending;
    }
    for (let index = 0; index < 64; index++) {
      const pending = awaited("library.previous")();
      const request: (typeof requests)[number] | undefined = requests[requests.length - 1];
      assert.ok(request);
      request.resolve(page(`back-${index}`, "more"));
      await pending;
    }
    const boundedCount = requests.length;
    // An exhausted back stack leaves Previous unmounted, so nothing can read further back.
    assert.throws(() => awaited("library.previous"), /no mounted handler/u);
    assert.equal(requests.length, boundedCount);
    await idle();

    await click("Refresh", "library.refresh");
    await settle(requests.length - 1, page("keyboard-control"));
    const focusCycle = new Set<string | null>();
    while (
      renderer.screen.queryFocused() !==
      renderer.screen.getByRole("button", { name: "Refresh" }).nodeId
    ) {
      const focused = renderer.screen.queryFocused();
      assert.equal(
        focusCycle.has(focused),
        false,
        "Refresh must be reachable before focus repeats",
      );
      focusCycle.add(focused);
      const tab = await renderer.user.keyboard({ key: "Tab" });
      assert.ok(tab.ok);
      await idle();
    }
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", { name: "Refresh" }).nodeId,
    );
    const beforeKeyboard = requests.length;
    const keyboard = await renderer.user.keyboard({ key: "Enter" });
    assert.ok(keyboard.ok);
    assert.equal(baseCommandId(keyboard.value.command?.commandId), "library.refresh");
    assert.equal(requests.slice(beforeKeyboard).length, 1);
    await settle(requests.length - 1, page("keyboard-refreshed"));
    assert.match(renderer.screen.captureText(), /keyboard-refreshed/u);

    await click("Refresh", "library.refresh");
    const longIdentity = {
      runtimeId: "r".repeat(100),
      historyId: "h".repeat(100),
      sessionId: "s".repeat(100),
    };
    await settle(requests.length - 1, {
      sessions: [longIdentity],
      nextCursor: null,
      truncated: false,
    });
    const longSelection = await renderer.user.clickTarget(
      renderer.screen.getByRole("listitem", {
        name: /^r+…r+ \/ h+…h+ \/ s+…s+$/u,
      }),
    );
    assert.ok(longSelection.ok);
    assert.equal(baseCommandId(longSelection.value.command?.commandId), "library.select");
    await idle();
    assert.match(renderer.screen.captureText(), /Selected identity: r{40}/u);
    await click("Refresh", "library.refresh");
    const closingRequest = requests.length - 1;
    await click("Close", "library.close");
    await settle(closingRequest, page("stale-closed"));
    assert.equal(closes, 1);
    assert.match(renderer.screen.captureText(), /Library closed/u);
    assert.doesNotMatch(renderer.screen.captureText(), /stale-closed/u);
    assert.equal(effects, 0);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      library.dispose();
    }
  }

  const missing = createRecordedSessionLibrary(context, undefined, () => {});
  const { renderer: unavailable, registry: missingRegistry } = renderViewSpied(missing.source, {
    viewport: { columns: 80, rows: 20 },
  });
  try {
    assert.equal(unavailable.native.acknowledgement.accepted, true);
    assert.match(unavailable.screen.captureText(), /unavailable/u);
    // Without a peer the Refresh control is disabled, so no handler is mounted to run an effect.
    assert.equal(
      missingRegistry.getHandler(liveCommandId(missingRegistry, "library.refresh")),
      undefined,
    );
    assert.equal(effects, 0);
  } finally {
    try {
      assert.equal(unavailable.dispose().ok, true);
    } finally {
      missing.dispose();
    }
  }

  const disposal = createRecordedSessionLibrary(context, peer, () => {});
  const disposalView = renderViewSpied(disposal.source, { viewport: { columns: 80, rows: 24 } });
  const pending = mountedAction(disposalView.registry, "library.refresh")();
  const disposalRequest = requests.length - 1;
  try {
    disposal.dispose();
    const disposedRequest = requests[disposalRequest];
    assert.ok(disposedRequest);
    disposedRequest.resolve(page("stale-disposed"));
    await pending;
    assert.equal(effects, 0);
  } finally {
    disposalView.renderer.dispose();
    disposal.dispose();
  }
});

void test("recorded reply preview stays read-only and rejects stale selected-session results", async () => {
  const context: RecordedLibraryContext = {
    connectionId: "private-connection",
    profileId: "request-profile",
    generation: 1,
    connected: true,
  };
  const pages: {
    cursor: string | undefined;
    resolve: (value: RemoteRecordedSessionPage) => void;
  }[] = [];
  const previews: {
    selected: EventHistoryIdentity;
    resolve: (value: RecordedReplyPreview) => void;
    reject: (cause: Error) => void;
  }[] = [];
  let effects = 0;
  const peer = {
    pageSessionCatalog(_query: SessionCatalogQuery, cursor?: string) {
      return new Promise<RemoteRecordedSessionPage>((resolve) =>
        pages.push({ cursor, resolve }),
      ).then(sessionCatalogFixture);
    },
    previewRecordedReply(selected: EventHistoryIdentity) {
      return new Promise<RecordedReplyPreview>((resolve, reject) =>
        previews.push({ selected, resolve, reject }),
      );
    },
    async openWorkspace() {
      effects++;
      throw new Error("must not attach");
    },
    async selectProfile() {
      effects++;
      throw new Error("must not change active profile");
    },
    async getSessionOriginal() {
      effects++;
      throw new Error("must not read originals");
    },
    async stopSession() {
      effects++;
      throw new Error("must not change active run");
    },
  };
  const library = createRecordedSessionLibrary(context, peer, () => {});
  const { renderer, awaited } = renderDetached(library.source, {
    viewport: { columns: 80, rows: 24 },
  });
  async function idle() {
    await renderer.user.idle();
    await library.source.whenIdle();
  }
  async function click(name: string, commandId: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    assert.equal(baseCommandId(receipt.value.command?.commandId), commandId);
    await idle();
  }
  async function select(id: string) {
    const name = `recorded-runtime / recorded-history / ${id}`;
    const target = renderer.screen.getByRole("listitem", {
      name,
    });
    const commandTargets = renderer.output.interaction.commandTargets.filter(
      (item) =>
        String(item.nodeId) === target.nodeId &&
        baseCommandId(item.semanticCommandId) === "library.select",
    );
    assert.equal(commandTargets.length, 1);
    const commandTarget = commandTargets[0];
    assert.ok(commandTarget);
    const receipt = await renderer.user.clickTarget(target);
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    assert.notEqual(receipt.value.targetId, null);
    assert.ok(receipt.value.command);
    assert.equal(receipt.value.command.commandId, commandTarget.commandId);
    assert.equal(receipt.value.command.targetId, commandTarget.nodeId);
    assert.equal(receipt.value.command.actionId, String(commandTarget.actionId));
    assert.equal(receipt.value.command.inputRoute, "pointer");
    await idle();
    assert.equal(renderer.screen.getByRole("listitem", { name }).node?.state.selected, true);
    assert.ok(
      renderer.screen
        .captureText()
        .includes(`Selected identity: recorded-runtime / recorded-history / ${id}`),
    );
  }
  async function settlePage(index: number, value: RemoteRecordedSessionPage) {
    const request = pages[index];
    assert.ok(request);
    request.resolve(value);
    await idle();
  }
  async function settlePreview(index: number, value: RecordedReplyPreview) {
    const request = previews[index];
    assert.ok(request);
    request.resolve(value);
    await idle();
  }
  async function rejectPreview(index: number, cause: Error) {
    const request = previews[index];
    assert.ok(request);
    request.reject(cause);
    await idle();
  }
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(pages.length, 0, "mount must not page in the background");
    assert.equal(previews.length, 0, "mount must not preview in the background");
    await click("Refresh", "library.refresh");
    await settlePage(0, {
      sessions: [identity("first"), identity("second")],
      nextCursor: "next-page",
      truncated: false,
    });
    assert.equal(previews.length, 0);

    await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "Search session titles" }),
    );
    const filtered = await renderer.user.fill("first");
    assert.ok(filtered.ok);
    await idle();
    assert.equal(pages.length, 1, "filter edits do not page the runtime");
    assert.equal(previews.length, 0, "filter edits do not preview the runtime");
    const unfiltered = await renderer.user.fill("");
    assert.ok(unfiltered.ok);
    await idle();
    // Title search is indexed: an edited query clears the page until Refresh runs it.
    await click("Refresh", "library.refresh");
    await settlePage(1, {
      sessions: [identity("first"), identity("second")],
      nextCursor: "next-page",
      truncated: false,
    });

    await select("first");
    assert.equal(previews.length, 0, "selection does not read saved replies");
    await click("Preview saved reply", "library.preview");
    assert.equal(previews.length, 1);
    assert.deepEqual(previews[0]?.selected, identity("first"));
    assert.match(renderer.screen.captureText(), /Reading saved assistant reply/u);
    // A pending preview leaves the control unmounted, so it cannot dispatch twice.
    assert.throws(() => awaited("library.preview"), /no mounted handler/u);
    assert.equal(previews.length, 1, "a pending preview cannot dispatch twice");

    await select("second");
    assert.doesNotMatch(renderer.screen.captureText(), /Reading saved assistant reply/u);
    await settlePreview(0, replyPreview(identity("first"), "late first reply must stay hidden"));
    assert.doesNotMatch(renderer.screen.captureText(), /late first reply must stay hidden/u);

    await click("Preview saved reply", "library.preview");
    assert.equal(previews.length, 2);
    assert.deepEqual(previews[1]?.selected, identity("second"));
    await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "Search session titles" }),
    );
    const filterWhilePending = await renderer.user.fill("second");
    assert.ok(filterWhilePending.ok);
    await idle();
    assert.doesNotMatch(renderer.screen.captureText(), /Reading saved assistant reply/u);
    await settlePreview(
      1,
      replyPreview(identity("second"), "late filtered reply must stay hidden"),
    );
    assert.doesNotMatch(renderer.screen.captureText(), /late filtered reply must stay hidden/u);
    const clearFilter = await renderer.user.fill("");
    assert.ok(clearFilter.ok);
    await idle();
    await click("Refresh", "library.refresh");
    await settlePage(2, {
      sessions: [identity("first"), identity("second")],
      nextCursor: "next-page",
      truncated: false,
    });
    await select("second");
    await click("Preview saved reply", "library.preview");
    assert.equal(previews.length, 3);
    assert.deepEqual(previews[2]?.selected, identity("second"));
    await settlePreview(
      2,
      replyPreview(identity("second"), "canonical saved reply\n/run remains plain data", {
        truncated: true,
      }),
    );
    const painted = renderer.screen.captureText();
    assert.match(painted, /canonical saved reply/u);
    assert.match(painted, /\/run remains plain data/u);
    assert.match(painted, /Latest admission at request time/u);
    assert.match(painted, /Request profile: request-profile/u);
    assert.match(painted, /Stored profile: stored-profile/u);
    assert.match(painted, /Submission: saved-submission/u);
    assert.match(painted, /Admission: 17/u);
    assert.match(painted, /Bounded excerpt; may be incomplete/u);
    assert.match(painted, /Read-only reply; not a transcript/u);
    assert.equal(effects, 0, "reply text never invokes an active-session action");

    await click("Preview saved reply", "library.preview");
    assert.equal(previews.length, 4);
    await click("Next", "library.next");
    assert.equal(pages.length, 4, "page navigation stays responsive during a reply read");
    assert.equal(pages[3]?.cursor, "next-page");
    await settlePage(3, page("third-page"));
    await settlePreview(3, replyPreview(identity("second"), "late page reply must stay hidden"));
    assert.doesNotMatch(renderer.screen.captureText(), /late page reply must stay hidden/u);

    await select("third-page");
    await click("Preview saved reply", "library.preview");
    assert.equal(previews.length, 5);
    library.updateContext(
      {
        connectionId: "new-connection",
        profileId: "new-profile",
        generation: 2,
        connected: true,
      },
      peer,
    );
    await idle();
    await settlePreview(
      4,
      replyPreview(identity("third-page"), "late context reply must stay hidden"),
    );
    assert.doesNotMatch(renderer.screen.captureText(), /late context reply must stay hidden/u);

    library.updateContext(context, peer);
    await idle();
    await click("Refresh", "library.refresh");
    await settlePage(4, page("mismatch"));
    await select("mismatch");
    await click("Preview saved reply", "library.preview");
    await settlePreview(5, {
      ...replyPreview(identity("mismatch"), "invalid DTO must stay hidden"),
      profileId: null,
    });
    assert.match(renderer.screen.captureText(), /Saved reply response invalid/u);
    assert.doesNotMatch(renderer.screen.captureText(), /invalid DTO must stay hidden/u);
    await click("Preview saved reply", "library.preview");
    await settlePreview(
      6,
      replyPreview(identity("other"), "wrong identity reply must stay hidden"),
    );
    assert.match(renderer.screen.captureText(), /Saved reply response invalid/u);
    assert.doesNotMatch(renderer.screen.captureText(), /wrong identity reply must stay hidden/u);
    await click("Preview saved reply", "library.preview");
    await rejectPreview(7, new Error("private backend diagnostic must not leak"));
    assert.match(renderer.screen.captureText(), /Preview failed; select to retry/u);
    assert.doesNotMatch(renderer.screen.captureText(), /private backend diagnostic/u);
    await click("Preview saved reply", "library.preview");
    const malformedRequest = previews[8];
    assert.ok(malformedRequest);
    // Exercise malformed runtime data at the peer response boundary.
    Reflect.apply(malformedRequest.resolve, undefined, [undefined]);
    await idle();
    assert.match(renderer.screen.captureText(), /Saved reply response invalid/u);
    assert.doesNotMatch(renderer.screen.captureText(), /Reading saved assistant reply/u);
    await click("Preview saved reply", "library.preview");
    assert.equal(previews.length, 10, "an invalid response leaves explicit retry usable");
    await settlePreview(
      9,
      replyPreview(identity("mismatch"), "valid reply after malformed result"),
    );
    assert.match(renderer.screen.captureText(), /valid reply after malformed result/u);
    assert.equal(effects, 0);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      library.dispose();
    }
  }
});

void test("recorded reply preview fits native compact layouts and legacy peers remain usable", async () => {
  const context: RecordedLibraryContext = {
    connectionId: "private-connection",
    profileId: "r".repeat(256),
    generation: "generation-one",
    connected: true,
  };
  const viewports = [
    { columns: 80, rows: 24 },
    { columns: 60, rows: 18 },
    { columns: 40, rows: 24 },
  ] as const;
  for (const viewport of viewports) {
    let pageReads = 0;
    let replyReads = 0;
    let messageReads = 0;
    let admissionReads = 0;
    const peer = {
      async pageSessionCatalog() {
        pageReads++;
        return sessionCatalogFixture({
          sessions: [identity("selected"), identity("unavailable")],
          nextCursor: null,
          truncated: false,
        });
      },
      async previewRecordedReply(selected: EventHistoryIdentity) {
        replyReads++;
        return selected.sessionId === "unavailable"
          ? replyPreview(selected, null)
          : replyPreview(selected, "Saved reply excerpt begins.\n".repeat(12), {
              submissionId: "s".repeat(256),
              profileId: "p".repeat(256),
              admissionSequence: "9".repeat(128),
            });
      },
      async pageRecordedMessages() {
        messageReads++;
        throw new Error("Saved text requires explicit Load");
      },
      async pageRecordedAdmissions() {
        admissionReads++;
        throw new Error("Admission metadata requires explicit Refresh");
      },
    };
    const library = createRecordedSessionLibrary(context, peer, () => {});
    const renderer = renderView(library.source, { viewport });
    async function idle() {
      await renderer.user.idle();
      await library.source.whenIdle();
    }
    async function click(name: string, commandId: string) {
      const receipt = await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name }),
      );
      assert.ok(
        receipt.ok,
        `${name} must remain available at ${viewport.columns}×${viewport.rows}`,
      );
      assert.equal(baseCommandId(receipt.value.command?.commandId), commandId);
      assert.equal(receipt.value.pointer?.activated, true);
      await idle();
    }
    function visibleBounds(role: "button" | "listitem" | "list" | "document", name: string) {
      const bounds = renderer.screen.getByRole(role, { name }).node?.bounds;
      assert.ok(bounds, `${name} must have native bounds at ${viewport.columns}×${viewport.rows}`);
      assert.ok(bounds.width > 0 && bounds.height > 0);
      assert.ok(bounds.column >= 0 && bounds.row >= 0);
      assert.ok(bounds.column + bounds.width <= viewport.columns);
      assert.ok(bounds.row + bounds.height <= viewport.rows);
    }
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      assert.equal(pageReads, 0, "mount must not read recorded identities");
      assert.equal(replyReads, 0, "mount must not read saved replies");
      await click("Refresh", "library.refresh");
      assert.equal(pageReads, 1);
      await renderer.user.clickTarget(
        renderer.screen.getByRole("listitem", {
          name: "recorded-runtime / recorded-history / selected",
        }),
      );
      await idle();
      assert.equal(replyReads, 0, "row selection must not fetch the reply");
      if (viewport.columns === 80) {
        const target = renderer.screen.getByRole("button", { name: "Preview saved reply" });
        for (let tabs = 0; tabs < 12 && renderer.screen.queryFocused() !== target.nodeId; tabs++) {
          const tab = await renderer.user.keyboard({ key: "Tab" });
          assert.ok(tab.ok);
          await idle();
        }
        assert.equal(renderer.screen.queryFocused(), target.nodeId);
        const activated = await renderer.user.keyboard({ key: "Enter" });
        assert.ok(activated.ok);
        assert.equal(baseCommandId(activated.value.command?.commandId), "library.preview");
        await idle();
      } else {
        await click("Preview saved reply", "library.preview");
      }
      assert.equal(replyReads, 1);
      const screen = renderer.screen.captureText();
      assert.match(screen, /Saved reply excerpt begins/u);
      assert.match(screen, /Bounded excerpt; may be incomplete/u);
      assert.match(screen, /Request profile: r+…/u);
      assert.match(screen, /Stored profile: p+…/u);
      assert.match(screen, /Submission: s+…/u);
      assert.match(screen, /Admission: 9+…/u);
      visibleBounds("button", "Close");
      visibleBounds("button", "Preview saved reply");
      visibleBounds("document", "Recorded reply provenance");
      visibleBounds("document", "Saved assistant reply excerpt");
      visibleBounds("list", "Recorded identities");
      visibleBounds("listitem", "recorded-runtime / recorded-history / selected");
      visibleBounds("button", "Read messages");
      visibleBounds("button", "Choose saved admission");
      assert.match(screen, /Read messages/u);
      assert.ok(
        screen.includes(viewport.columns < 60 ? "Choose admission" : "Choose saved admission"),
      );
      await click("Read messages", "library.messages");
      assert.match(renderer.screen.captureText(), /This admission's saved messages/u);
      assert.equal(messageReads, 0, "opening the reader must not fetch text");
      await click("Close", "recordedMessages.close");
      assert.match(renderer.screen.captureText(), /Saved reply excerpt begins/u);
      visibleBounds("button", "Choose saved admission");
      await click("Choose saved admission", "library.admissions");
      assert.match(renderer.screen.captureText(), /Canonical saved admissions/u);
      assert.equal(admissionReads, 0, "opening the browser must not fetch metadata");
      await click("Close", "recordedAdmissions.close");
      assert.match(renderer.screen.captureText(), /Saved reply excerpt begins/u);
      visibleBounds("list", "Recorded identities");
      assert.equal(pageReads, 1, "returning must retain the recorded identity page");
      assert.equal(replyReads, 1, "returning must retain the saved reply preview");
      assert.equal(messageReads, 0);
      assert.equal(admissionReads, 0);

      if (viewport.columns === 80) {
        const unavailable = await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", {
            name: "recorded-runtime / recorded-history / unavailable",
          }),
        );
        assert.ok(unavailable.ok);
        await idle();
        await click("Preview saved reply", "library.preview");
        assert.match(renderer.screen.captureText(), /Saved assistant reply unavailable/u);
        assert.match(renderer.screen.captureText(), /unknown/u);
        assert.equal(renderer.screen.captureText().includes("Saved reply excerpt begins"), false);
      }
    } finally {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        library.dispose();
      }
    }
  }

  const legacyPeer = {
    async pageSessionCatalog() {
      return sessionCatalogFixture(page("legacy"));
    },
  };
  const legacy = createRecordedSessionLibrary(context, legacyPeer, () => {});
  const { renderer: legacyRenderer, registry: legacyRegistry } = renderViewSpied(legacy.source, {
    viewport: { columns: 60, rows: 18 },
  });
  try {
    await mountedAction(legacyRegistry, "library.refresh")();
    await legacyRenderer.user.idle();
    await legacy.source.whenIdle();
    const selection = await legacyRenderer.user.clickTarget(
      legacyRenderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / legacy",
      }),
    );
    assert.ok(selection.ok);
    await legacyRenderer.user.idle();
    await legacy.source.whenIdle();
    const preview = await legacyRenderer.user.clickTarget(
      legacyRenderer.screen.getByRole("button", { name: "Preview saved reply" }),
    );
    assert.ok(preview.ok);
    assert.equal(baseCommandId(preview.value.command?.commandId), "library.preview");
    await legacyRenderer.user.idle();
    await legacy.source.whenIdle();
    assert.match(legacyRenderer.screen.captureText(), /Saved reply unavailable for this peer/u);
    assert.ok(
      legacyRenderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / legacy",
      }),
    );
    const close = await legacyRenderer.user.clickTarget(
      legacyRenderer.screen.getByRole("button", { name: "Close" }),
    );
    assert.ok(close.ok);
    assert.equal(baseCommandId(close.value.command?.commandId), "library.close");
  } finally {
    try {
      assert.equal(legacyRenderer.dispose().ok, true);
    } finally {
      legacy.dispose();
    }
  }
});

void test("recorded reply reads stop at close or disposal and reopen only by explicit action", async () => {
  const context: RecordedLibraryContext = {
    connectionId: "private-connection",
    profileId: "request-profile",
    generation: 1,
    connected: true,
  };
  const pending: ((value: RecordedReplyPreview) => void)[] = [];
  let closes = 0;
  const peer = {
    async pageSessionCatalog() {
      return sessionCatalogFixture(page("selected"));
    },
    previewRecordedReply() {
      return new Promise<RecordedReplyPreview>((resolve) => pending.push(resolve));
    },
  };
  const library = createRecordedSessionLibrary(context, peer, () => closes++);
  const { renderer, registry } = renderViewSpied(library.source, {
    viewport: { columns: 80, rows: 24 },
  });
  async function idle() {
    await renderer.user.idle();
    await library.source.whenIdle();
  }
  async function selectAndPreview() {
    await mountedAction(registry, "library.refresh")();
    await idle();
    const selection = await renderer.user.clickTarget(
      renderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / selected",
      }),
    );
    assert.ok(selection.ok);
    assert.equal(baseCommandId(selection.value.command?.commandId), "library.select");
    await idle();
    const preview = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Preview saved reply" }),
    );
    assert.ok(preview.ok);
    assert.equal(baseCommandId(preview.value.command?.commandId), "library.preview");
    await idle();
  }
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await selectAndPreview();
    assert.equal(pending.length, 1);
    assert.match(renderer.screen.captureText(), /Reading saved assistant reply/u);
    const close = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close" }),
    );
    assert.ok(close.ok);
    assert.equal(baseCommandId(close.value.command?.commandId), "library.close");
    assert.equal(closes, 1);
    const beforeLateClose = renderer.screen.captureText();
    const lateClose = pending[0];
    assert.ok(lateClose);
    lateClose(replyPreview(identity("selected"), "late closed reply must stay hidden"));
    await idle();
    assert.equal(renderer.screen.captureText(), beforeLateClose);
    assert.doesNotMatch(renderer.screen.captureText(), /late closed reply must stay hidden/u);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      library.dispose();
    }
  }

  let reopenedCalls = 0;
  const reopenedPeer = {
    async pageSessionCatalog() {
      return sessionCatalogFixture(page("selected"));
    },
    async previewRecordedReply(selected: EventHistoryIdentity) {
      reopenedCalls++;
      return replyPreview(selected, "fresh explicit preview");
    },
  };
  const reopened = createRecordedSessionLibrary(context, reopenedPeer, () => {});
  const { renderer: reopenedRenderer, registry: reopenedRegistry } = renderViewSpied(
    reopened.source,
    { viewport: { columns: 80, rows: 24 } },
  );
  try {
    assert.equal(reopenedRenderer.native.acknowledgement.accepted, true);
    assert.equal(reopenedRenderer.screen.captureText().includes("fresh explicit preview"), false);
    await mountedAction(reopenedRegistry, "library.refresh")();
    await reopenedRenderer.user.idle();
    await reopened.source.whenIdle();
    const selection = await reopenedRenderer.user.clickTarget(
      reopenedRenderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / selected",
      }),
    );
    assert.ok(selection.ok);
    await reopenedRenderer.user.idle();
    await reopened.source.whenIdle();
    const preview = await reopenedRenderer.user.clickTarget(
      reopenedRenderer.screen.getByRole("button", { name: "Preview saved reply" }),
    );
    assert.ok(preview.ok);
    assert.equal(baseCommandId(preview.value.command?.commandId), "library.preview");
    await reopenedRenderer.user.idle();
    await reopened.source.whenIdle();
    assert.match(reopenedRenderer.screen.captureText(), /fresh explicit preview/u);
    assert.equal(reopenedCalls, 1);
    void mountedAction(reopenedRegistry, "library.preview")();
    void mountedAction(reopenedRegistry, "library.close")();
    await reopenedRenderer.user.idle();
    await reopened.source.whenIdle();
    assert.equal(reopenedCalls, 1, "close before the queued read dispatch prevents the peer call");
  } finally {
    try {
      assert.equal(reopenedRenderer.dispose().ok, true);
    } finally {
      reopened.dispose();
    }
  }

  const disposedPending: ((value: RecordedReplyPreview) => void)[] = [];
  const disposalPeer = {
    async pageSessionCatalog() {
      return sessionCatalogFixture(page("selected"));
    },
    previewRecordedReply() {
      return new Promise<RecordedReplyPreview>((resolve) => disposedPending.push(resolve));
    },
  };
  const disposal = createRecordedSessionLibrary(context, disposalPeer, () => {});
  const { renderer: disposalRenderer, registry: disposalRegistry } = renderViewSpied(
    disposal.source,
    { viewport: { columns: 80, rows: 24 } },
  );
  try {
    await mountedAction(disposalRegistry, "library.refresh")();
    await disposalRenderer.user.idle();
    await disposal.source.whenIdle();
    const row = await disposalRenderer.user.clickTarget(
      disposalRenderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / selected",
      }),
    );
    assert.ok(row.ok);
    await disposalRenderer.user.idle();
    await disposal.source.whenIdle();
    const preview = await disposalRenderer.user.clickTarget(
      disposalRenderer.screen.getByRole("button", { name: "Preview saved reply" }),
    );
    assert.ok(preview.ok);
    await disposalRenderer.user.idle();
    assert.equal(disposedPending.length, 1);
    const beforeDispose = disposalRenderer.screen.captureText();
    disposal.dispose();
    const lateDispose = disposedPending[0];
    assert.ok(lateDispose);
    lateDispose(replyPreview(identity("selected"), "late disposed reply must stay hidden"));
    await disposalRenderer.user.idle();
    await disposal.source.whenIdle();
    assert.equal(disposalRenderer.screen.captureText(), beforeDispose);
    assert.doesNotMatch(
      disposalRenderer.screen.captureText(),
      /late disposed reply must stay hidden/u,
    );
  } finally {
    try {
      assert.equal(disposalRenderer.dispose().ok, true);
    } finally {
      disposal.dispose();
    }
  }
});

void test("Library explicitly opens canonical saved admission messages", async () => {
  const selected = identity("message-session");
  const reads: { selection: { submissionId: string; cursor?: string } | undefined }[] = [];
  const context = {
    connectionId: "connection",
    profileId: "current-profile",
    generation: 1,
    connected: true,
  };
  const library = createRecordedSessionLibrary(
    context,
    {
      async pageSessionCatalog() {
        return sessionCatalogFixture({ sessions: [selected], nextCursor: null, truncated: false });
      },
      async pageRecordedMessages(requestIdentity, selection) {
        assert.deepEqual(requestIdentity, selected);
        reads.push({ selection });
        return {
          identity: selected,
          status: "available",
          submissionId: "saved-submission",
          profileId: "saved-profile",
          admissionSequence: "17",
          cursor: selection?.cursor ?? "first-cut",
          nextCursor: selection?.cursor === "next-cut" ? null : "next-cut",
          messages: [
            {
              sequence: "18",
              kind: "user-message",
              offset: 0,
              text:
                selection?.cursor === "next-cut"
                  ? "NEXT-PAGE-TAIL"
                  : Array.from({ length: 32 }, (_, index) => `saved text ${index}`).join("\n") +
                    "\nFIRST-PAGE-TAIL",
              final: true,
            },
          ],
        };
      },
    },
    () => {},
  );
  const renderer = renderView(library.source, { viewport: { columns: 60, rows: 18 } });
  async function idle() {
    await renderer.user.idle();
    await library.source.whenIdle();
  }
  async function click(role: "button" | "listitem", name: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    await idle();
  }
  try {
    await click("button", "Refresh");
    await click("listitem", "recorded-runtime / recorded-history / message-session");
    assert.equal(reads.length, 0);
    await click("button", "Read messages");
    assert.equal(reads.length, 0, "opening the reader must not load text");
    await click("button", "Load");
    let seen = renderer.screen.captureText();
    for (let step = 0; step < 12 && !seen.includes("FIRST-PAGE-TAIL"); step++) {
      await click("button", "Down");
      seen += "\n" + renderer.screen.captureText();
    }
    assert.match(seen, /FIRST-PAGE-TAIL/u);
    await click("button", "Next");
    assert.match(renderer.screen.captureText(), /NEXT-PAGE-TAIL/u);
    assert.deepEqual(reads[1]?.selection, { submissionId: "saved-submission", cursor: "next-cut" });
    await click("button", "Back");
    assert.deepEqual(reads[2]?.selection, {
      submissionId: "saved-submission",
      cursor: "first-cut",
    });
    await click("button", "Close");
    assert.ok(
      renderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / message-session",
      }).nodeId,
    );
    assert.ok(renderer.screen.getByRole("button", { name: "Read messages" }).nodeId);
    assert.equal(reads.length, 3);
    await click("button", "Read messages");
    library.updateContext({ ...context, generation: 2 }, undefined);
    await idle();
    assert.doesNotMatch(renderer.screen.captureText(), /This admission's saved messages/u);
    assert.equal(reads.length, 3);
  } finally {
    renderer.dispose();
    library.dispose();
  }
});

void test("Library filtered sessions return to their retained selection", async () => {
  for (const columns of [80, 40]) {
    const queries: unknown[] = [];
    const reads: unknown[] = [];
    let catalogs = 0;
    const library = createRecordedSessionLibrary(
      { connectionId: "connection", profileId: "current", generation: 1, connected: true },
      {
        async pageSessionCatalog() {
          catalogs++;
          return sessionCatalogFixture(page("selected"));
        },
        async pageFilteredRecordedSessions(filter) {
          queries.push(filter);
          return {
            scope: { runtimeId: "recorded-runtime", historyId: "recorded-history" },
            filter,
            cursor: "filter-cut",
            nextCursor: null,
            metadataTiming: "current-records",
            sessions: [
              {
                identity: identity("older"),
                submissionId: "saved-7",
                profileId: "stored-profile",
                admissionSequence: "7",
                recovery: "completed",
              },
            ],
          };
        },
        async pageRecordedMessages(requestIdentity, selection) {
          reads.push({ identity: requestIdentity, selection });
          return {
            identity: identity("older"),
            status: "available",
            submissionId: "saved-7",
            profileId: "stored-profile",
            admissionSequence: "7",
            cursor: "text-cut",
            nextCursor: null,
            messages: [
              {
                sequence: "8",
                kind: "assistant-message",
                offset: 0,
                text: "EXACT FILTERED SAVED",
                final: true,
              },
            ],
          };
        },
      },
      () => {},
    );
    const renderer = renderView(library.source, { viewport: { columns, rows: 24 } });
    async function idle() {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok((await renderer.user.idle()).ok);
    }
    async function click(role: "button" | "textbox" | "listitem", name: string) {
      const receipt = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
      assert.ok(receipt.ok);
      assert.equal(receipt.value.pointer?.activated, true);
      await idle();
    }
    try {
      await click("button", "Refresh");
      await click("textbox", "Search session titles");
      assert.ok((await renderer.user.fill("selected")).ok);
      await idle();
      // Title search is indexed: Refresh runs the edited query.
      await click("button", "Refresh");
      await click("listitem", "recorded-runtime / recorded-history / selected");
      await click("button", "Filter recorded sessions");
      assert.deepEqual(queries, []);
      await click("textbox", "Saved profile ID (empty means All)");
      assert.ok((await renderer.user.fill("stored-profile")).ok);
      await idle();
      assert.deepEqual(queries, []);
      await click("button", "Apply/Refresh");
      assert.deepEqual(queries, [{ profileId: "stored-profile", recovery: null }]);
      await click("listitem", "older · completed");
      await click("button", "Read selected");
      assert.deepEqual(reads, []);
      await click("button", "Load");
      assert.deepEqual(reads, [
        {
          identity: identity("older"),
          selection: { submissionId: "saved-7" },
        },
      ]);
      assert.match(renderer.screen.captureText(), /EXACT FILTERED SAVED/u);
      assert.ok(renderer.native.applied.nativeFrame);
      await click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", {
          name: "Saved profile ID (empty means All)",
        }).node?.value,
        "stored-profile",
      );
      await click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", {
          name: "Search session titles",
        }).node?.value,
        "selected",
      );
      assert.match(renderer.screen.captureText(), /Selected identity:/u);
      assert.ok(renderer.screen.getByRole("button", { name: "Read messages" }));
      // Browse plus the explicit title search; closing child views refetches nothing.
      assert.equal(catalogs, 2);
      await click("button", "Search saved messages");
      assert.ok(renderer.screen.getByRole("textbox", { name: "Saved text query" }));
      await click("button", "Close");
      assert.ok(renderer.screen.getByRole("button", { name: "Filter recorded sessions" }));
    } finally {
      renderer.dispose();
      library.dispose();
    }
  }
});

void test("session library names pins and archives recorded sessions without replay or stale publication", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-library-catalogue-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const collection = {
    runtimeId: "recorded-runtime",
    historyId: "recorded-history",
    clientId: "source-client",
  };
  const state: RecordedLibraryState = { names: new Map(), queries: new Map(), pending: new Map() };
  const context: RecordedLibraryContext = {
    connectionId: "catalogue-ui",
    profileId: "profile-a",
    generation: 1,
    connected: true,
  };
  let loseResponse = false;
  let writes = 0;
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
      writes++;
      const result = await journal.updateSessionMetadata(
        collection,
        identity(sessionId),
        revision,
        values,
      );
      if (loseResponse) {
        loseResponse = false;
        throw new Error("injected lost response after commit");
      }
      return result;
    },
  };
  interface MountedLibrary {
    readonly library: RecordedSessionLibrary;
    readonly renderer: ComponentTestRenderer<null>;
    readonly registry: UIActionRegistry;
  }
  function mount(columns: number): MountedLibrary {
    const library = createRecordedSessionLibrary(context, peer, () => {}, state);
    return { library, ...renderViewSpied(library.source, { viewport: { columns, rows: 24 } }) };
  }
  let mounted: MountedLibrary | undefined;
  async function click(role: "button" | "textbox" | "listitem", name: string) {
    if (!mounted) throw new Error("library not mounted");
    const { library, renderer } = mounted;
    const target = renderer.screen.getByRole(role, { name });
    const bounds = target.node?.bounds;
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    assert.ok(
      bounds.column >= 0 &&
        bounds.row >= 0 &&
        bounds.column + bounds.width <= renderer.frame.columns &&
        bounds.row + bounds.height <= renderer.frame.rows,
    );
    assert.ok((await renderer.user.clickTarget(target)).ok);
    await library.source.whenIdle();
    assert.ok((await renderer.user.idle()).ok);
  }
  async function waitForRow(name: string) {
    if (!mounted) throw new Error("library not mounted");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined && mounted.renderer.screen.queryByRole("listitem", { name }) !== null,
      `catalogue row ${name}`,
    );
  }
  async function search(text: string, expected: string) {
    if (!mounted) throw new Error("library not mounted");
    await click("textbox", "Search session titles");
    assert.ok((await mounted.renderer.user.fill(text)).ok);
    await click("button", "Refresh");
    await waitForRow(expected);
  }
  async function details(name: string) {
    await click("listitem", name);
    await click("button", "Session details");
  }
  function retire() {
    if (!mounted) return;
    assert.ok(mounted.renderer.dispose().ok);
    mounted.library.dispose();
    mounted = undefined;
  }
  try {
    for (let index = 0; index < 300; index++) {
      const target = {
        identity: identity(`session-${String(index).padStart(3, "0")}`),
        clientId: collection.clientId,
        submissionId: "saved",
        profileId: index % 2 ? "profile-b" : "profile-a",
      };
      await journal.admit({ scope: target, payload: { text: "private admission" } });
      await journal.conversation.appendRecord({
        ...target,
        recordId: "user",
        kind: "user-message",
        content: { text: "retained content, never a title" },
      });
    }
    const target = {
      identity: identity("session-001"),
      clientId: collection.clientId,
      submissionId: "saved",
      profileId: "profile-b",
    };
    await journal.recordIntent(target, "unknown", { operation: "must not replay" });
    const before = await journal.readSubmission(target);
    const sequence = await journal.lastSequence();
    mounted = mount(80);
    await click("button", "Refresh");
    await waitForRow("recorded-runtime / recorded-history / session-299");
    assert.ok(
      mounted.renderer.output.interaction.commandTargets.filter(
        (entry) => baseCommandId(entry.semanticCommandId) === "library.select",
      ).length <= 32,
    );
    await search("session-001", "recorded-runtime / recorded-history / session-001");
    await details("recorded-runtime / recorded-history / session-001");
    await click("textbox", "Session name");
    assert.ok((await mounted.renderer.user.fill("Alpha session")).ok);
    await mounted.renderer.user.idle();
    assert.equal(writes, 0);
    assert.equal(state.names.size, 1);
    retire();
    mounted = mount(80);
    await click("button", "Refresh");
    await waitForRow("recorded-runtime / recorded-history / session-001");
    await details("recorded-runtime / recorded-history / session-001");
    assert.equal(
      mounted.renderer.screen.getByRole("textbox", { name: "Session name" }).node?.value,
      "Alpha session",
    );
    const oldNode = mounted.renderer.screen.getByRole("button", { name: "Save name" }).nodeId;
    assert.ok(oldNode);
    const stale: UIActionContext = {
      nodeId: oldNode,
      actionId: "stale-save",
      commandId: "library.metadata.save",
      inputRoute: "pointer",
    };
    const staleSave = mountedAction(mounted.registry, "library.metadata.save");
    await journal.updateSessionMetadata(collection, target.identity, "0", {
      title: "Other editor",
      pinned: false,
      archived: false,
    });
    await click("button", "Read back details");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("button", { name: "Use current revision" }) !== null,
      "conflict readback",
    );
    await dispatchRefused(
      () => staleSave(stale),
      () => writes,
    );
    assert.equal(writes, 0);
    assert.equal(
      (await journal.getSessionMetadata(collection, target.identity))?.title,
      "Other editor",
    );
    assert.equal(
      mounted.renderer.screen.getByRole("textbox", { name: "Session name" }).node?.value,
      "Alpha session",
    );
    await click("button", "Use current revision");
    loseResponse = true;
    await click("button", "Save name");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        state.pending.size === 1 &&
        mounted?.renderer.screen.getByRole("button", { name: "Read back details" }).node?.state
          .disabled === false,
      "uncertain save reconciliation control",
    );
    assert.equal(writes, 1);
    assert.equal(
      (await journal.getSessionMetadata(collection, target.identity))?.title,
      "Alpha session",
    );
    assert.equal(state.names.size, 1);
    retire();
    mounted = mount(40);
    await search("Alpha", "Alpha session");
    await details("Alpha session");
    assert.equal(
      mounted.renderer.screen.getByRole("textbox", { name: "Session name" }).node?.value,
      "Alpha session",
    );
    assert.equal(
      mounted.renderer.screen.getByRole("button", { name: "Save name" }).node?.state.disabled,
      true,
    );
    await click("button", "Read back details");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () => state.pending.size === 0 && state.names.size === 0,
      "exact metadata readback",
    );
    assert.equal(writes, 1);
    await click("button", "Pin session");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("button", { name: "Unpin session" }) !== null,
      "pin acknowledgement",
    );
    await click("button", "Back to library");
    await waitForRow("Pinned · Alpha session");
    await search("", "Pinned · Alpha session");
    const pinned = mounted.renderer.screen.getByRole("listitem", { name: "Pinned · Alpha session" })
      .node?.bounds;
    const recent = mounted.renderer.screen.getByRole("listitem", {
      name: "recorded-runtime / recorded-history / session-299",
    }).node?.bounds;
    assert.ok(pinned && recent && pinned.row < recent.row);
    await click("button", "Pinned: any");
    await waitForRow("Pinned · Alpha session");
    assert.equal(
      mounted.renderer.screen.queryByRole("listitem", {
        name: "recorded-runtime / recorded-history / session-299",
      }),
      null,
    );
    await details("Pinned · Alpha session");
    await click("button", "Archive session");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("button", { name: "Restore session" }) !== null,
      "archive acknowledgement",
    );
    await click("button", "Back to library");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("listitem", { name: "Pinned · Alpha session" }) ===
          null &&
        mounted.renderer.screen.getByRole("button", { name: "Refresh" }).node?.state.disabled ===
          false,
      "active-view archive exclusion",
    );
    await click("button", "View: active");
    await waitForRow("Pinned · Archived · Alpha session");
    await details("Pinned · Archived · Alpha session");
    await click("button", "Restore session");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("button", { name: "Archive session" }) !== null,
      "restore acknowledgement",
    );
    await click("button", "Back to library");
    await click("button", "View: archived");
    await waitForRow("Pinned · Alpha session");
    await click("button", "Profiles: all");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("listitem", { name: "Pinned · Alpha session" }) ===
          null &&
        mounted.renderer.screen.getByRole("button", { name: "Refresh" }).node?.state.disabled ===
          false,
      "actual saved-profile filtering",
    );
    await click("button", "Profile: current");
    await waitForRow("Pinned · Alpha session");
    await click("button", "State: all");
    await waitForNativeWorkspace(
      mounted.library.source,
      mounted.renderer,
      () =>
        mounted !== undefined &&
        mounted.renderer.screen.queryByRole("listitem", { name: "Pinned · Alpha session" }) ===
          null &&
        mounted.renderer.screen.getByRole("button", { name: "Refresh" }).node?.state.disabled ===
          false,
      "pending-state filtering",
    );
    await click("button", "State: pending");
    await waitForRow("Pinned · Alpha session");
    assert.equal(writes, 4);
    assert.equal(await journal.lastSequence(), sequence);
    assert.deepEqual(await journal.readSubmission(target), before);
  } finally {
    retire();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
