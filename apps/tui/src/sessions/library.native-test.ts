import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import type { RemoteRecordedSessionPage } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createRecordedSessionLibrary, type RecordedLibraryContext } from "./library.tsx";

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
    pageRecordedSessions(cursor?: string) {
      return new Promise<RemoteRecordedSessionPage>((resolve, reject) =>
        requests.push({ cursor, resolve, reject }),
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
  const library = createRecordedSessionLibrary(context, peer, () => closes++);
  const renderer = testRender(library.source, {
    viewport: { columns: 100, rows: 24 },
    actions: {
      ...library.actions,
      "library.refresh": () => {
        void library.actions["library.refresh"]();
      },
      "library.next": () => {
        void library.actions["library.next"]();
      },
      "library.previous": () => {
        void library.actions["library.previous"]();
      },
    },
  });
  async function idle() {
    await renderer.user.idle();
    await library.source.whenIdle();
  }
  async function click(name: string, commandId: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    assert.equal(receipt.value.command?.commandId, commandId);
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
    assert.equal(selection.value.command?.commandId, "library.select");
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
      renderer.screen.getByRole("textbox", { name: "Filter identities on this page" }),
    );
    const filled = await renderer.user.fill("second");
    assert.ok(filled.ok);
    await idle();
    assert.match(renderer.screen.captureText(), /No identities match on this page/u);
    assert.equal(requests.length, 3, "page-local filtering must not query the runtime");
    await renderer.user.fill("");
    await idle();
    await click("Refresh", "library.refresh");
    await settle(3, {
      sessions: Array.from({ length: 70 }, (_, index) => identity(`bounded-${index}`)),
      nextCursor: "more",
      truncated: true,
    });
    assert.match(renderer.screen.captureText(), /64 identities on this page/u);
    const firstBounded = await renderer.user.clickTarget(
      renderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / bounded-0",
      }),
    );
    assert.ok(firstBounded.ok);
    assert.equal(firstBounded.value.pointer?.activated, true);
    assert.equal(firstBounded.value.command?.commandId, "library.select");
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("listitem", {
        name: "recorded-runtime / recorded-history / bounded-0",
      }).nodeId,
    );
    const end = await renderer.user.keyboard({ key: "End" });
    assert.ok(end.ok);
    assert.equal(end.value.command?.commandId, "selection.last");
    await idle();
    const lastBounded = renderer.screen.getByRole("listitem", {
      name: "recorded-runtime / recorded-history / bounded-63",
    });
    assert.ok(lastBounded.node?.bounds);
    const lastSelection = await renderer.user.clickTarget(lastBounded);
    assert.ok(lastSelection.ok);
    await idle();
    assert.match(renderer.screen.captureText(), /Selected identity:.*bounded-63/u);
    assert.equal(
      renderer.screen.queryByRole("listitem", {
        name: "recorded-runtime / recorded-history / bounded-64",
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
    assert.match(renderer.screen.captureText(), /No recorded identities/u);

    // More than 64 forward pages cannot accumulate an unbounded back stack.
    const restart = library.actions["library.refresh"]();
    const restartRequest = requests[requests.length - 1];
    assert.ok(restartRequest);
    restartRequest.resolve(page("bounded-navigation", "more"));
    await restart;
    for (let index = 0; index < 66; index++) {
      const pending = library.actions["library.next"]();
      const request: (typeof requests)[number] | undefined = requests[requests.length - 1];
      assert.ok(request);
      request.resolve(page(`navigation-${index}`, "more"));
      await pending;
    }
    for (let index = 0; index < 64; index++) {
      const pending = library.actions["library.previous"]();
      const request: (typeof requests)[number] | undefined = requests[requests.length - 1];
      assert.ok(request);
      request.resolve(page(`back-${index}`, "more"));
      await pending;
    }
    const boundedCount = requests.length;
    await library.actions["library.previous"]();
    assert.equal(requests.length, boundedCount);
    await idle();

    await click("Refresh", "library.refresh");
    await settle(requests.length - 1, page("keyboard-control"));
    for (
      let tabs = 0;
      tabs < 6 &&
      renderer.screen.queryFocused() !==
        renderer.screen.getByRole("button", { name: "Refresh" }).nodeId;
      tabs++
    ) {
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
    assert.equal(keyboard.value.command?.commandId, "library.refresh");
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
    await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "Filter identities on this page" }),
    );
    const beforeLongFilter = requests.length;
    const longFilter = await renderer.user.fill(longIdentity.historyId);
    assert.ok(longFilter.ok);
    await idle();
    assert.equal(requests.length, beforeLongFilter);
    const longSelection = await renderer.user.clickTarget(
      renderer.screen.getByRole("listitem", {
        name: /^r+…r+ \/ h+…h+ \/ s+…s+$/u,
      }),
    );
    assert.ok(longSelection.ok);
    assert.equal(longSelection.value.command?.commandId, "library.select");
    await idle();
    assert.match(renderer.screen.captureText(), /Selected identity: r{40}/u);
    await renderer.user.clickTarget(
      renderer.screen.getByRole("textbox", { name: "Filter identities on this page" }),
    );
    const clearedLongFilter = await renderer.user.fill("");
    assert.ok(clearedLongFilter.ok);
    await idle();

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
  const unavailable = testRender(missing.source, {
    viewport: { columns: 80, rows: 20 },
    actions: missing.actions,
  });
  try {
    assert.equal(unavailable.native.acknowledgement.accepted, true);
    assert.match(unavailable.screen.captureText(), /unavailable/u);
    await missing.actions["library.refresh"]();
    assert.equal(effects, 0);
  } finally {
    try {
      assert.equal(unavailable.dispose().ok, true);
    } finally {
      missing.dispose();
    }
  }

  const disposal = createRecordedSessionLibrary(context, peer, () => {});
  const pending = disposal.actions["library.refresh"]();
  const disposalRequest = requests.length - 1;
  try {
    disposal.dispose();
    const disposedRequest = requests[disposalRequest];
    assert.ok(disposedRequest);
    disposedRequest.resolve(page("stale-disposed"));
    await pending;
    assert.equal(effects, 0);
  } finally {
    disposal.dispose();
  }
});
