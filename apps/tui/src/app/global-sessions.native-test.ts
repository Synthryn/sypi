import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
import type { SessionCatalogQuery } from "../../../../packages/protocol/src/session-catalog.ts";
await prepareFullPresentation();

async function fixture(hold = false) {
  const service = await recordedServiceFixture("global-titles", "client.session.catalog.page");
  for (const [id, savedTitle] of [
    ["alpha", "Alpha saved work"],
    ["beta", "Beta saved work"],
  ] as const) {
    await service.journal.admit({
      scope: {
        identity: { ...service.identity, sessionId: id },
        clientId: "saved-client",
        submissionId: `saved-${id}`,
      },
      payload: { text: "Never submit this retained record" },
    });
    const result = await service.peer.updateSessionMetadata?.(id, "0", {
      title: savedTitle,
      pinned: false,
      archived: false,
    });
    assert.equal(result?.status, "updated");
  }
  const initial = await service.peer.openWorkspace();
  const reads: SessionCatalogQuery[] = [];
  const railReads: SessionCatalogQuery[] = [];
  let railActive = 0;
  let railGate: Promise<void> | undefined;
  let releaseRail: (() => void) | undefined;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let readDone!: () => void;
  const firstCompleted = new Promise<void>((resolve) => {
    readDone = resolve;
  });
  let readsActive = 0;
  let maximumActive = 0;
  let sends = 0;
  const workspace = createClientWorkspace({
    initialSnapshot: initial.runtime,
    initialSnapshotFrame: initial.snapshotFrame,
    profilePeer: {
      ...service.peer,
      async pageSessionCatalog(catalogQuery, cursor) {
        if (!service.peer.pageSessionCatalog) throw new Error("session catalogue unavailable");
        if (catalogQuery.title === "") {
          railReads.push(catalogQuery);
          const gate = railGate;
          railGate = undefined;
          railActive++;
          try {
            const page = await service.peer.pageSessionCatalog(catalogQuery, cursor);
            if (gate) await gate;
            return page;
          } finally {
            railActive--;
          }
        }
        reads.push(catalogQuery);
        readsActive++;
        maximumActive = Math.max(maximumActive, readsActive);
        try {
          const result = await service.peer.pageSessionCatalog(catalogQuery, cursor);
          if (hold) {
            hold = false;
            await held;
          }
          return result;
        } finally {
          readsActive--;
          readDone();
        }
      },
    },
    requestResync: (reason) => {
      throw new Error(reason);
    },
    sendFrame: async () => {
      sends++;
      throw new Error("title search must not submit");
    },
  });
  const renderer = renderNode(createElement(workspace.Frame), {
    viewport: { columns: 100, rows: 40 },
    actions: workspace.actions,
  });
  const journey = createNativeJourney(renderer);
  async function query(value: string) {
    await journey.click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill(value)).ok);
    await journey.idle();
  }
  async function title(name: string) {
    await waitForNativeWorkspace(
      workspace,
      renderer,
      () => !!renderer.screen.queryByRole("listitem", { name })?.node?.bounds,
      "saved title result",
    );
  }
  return {
    service,
    initial,
    workspace,
    renderer,
    journey,
    query,
    title,
    reads,
    railReads,
    holdRail() {
      let resolve!: () => void;
      railGate = new Promise<void>((done) => {
        resolve = done;
      });
      releaseRail = resolve;
      return resolve;
    },
    async settleRail() {
      await waitForNativeWorkspace(
        workspace,
        renderer,
        () => railActive === 0,
        "rail catalogue reads settle",
      );
      await journey.idle();
    },
    release,
    firstCompleted,
    sends: () => sends,
    maximumActive: () => maximumActive,
    async close() {
      release();
      releaseRail?.();
      try {
        assert.ok(renderer.dispose().ok);
      } finally {
        workspace.dispose();
        await service.close();
      }
    },
  };
}

void test(
  "global saved-session search reads only selected titles and opens a retained record",
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    try {
      await f.journey.click("textbox", "Message input");
      assert.ok((await f.renderer.user.fill("Unsent current draft")).ok);
      await f.journey.click("button", "Search");
      await f.query("@profiles Default");
      assert.equal(f.reads.length, 0);
      await f.query("@sessions Alpha");
      await f.title("Alpha saved work");
      assert.ok(f.reads.length > 0);
      assert.ok(f.reads.every((query) => query.title === "Alpha"));
      assert.equal(f.renderer.screen.queryByRole("listitem", { name: "Beta saved work" }), null);
      await f.journey.click("listitem", "Alpha saved work");
      await waitForNativeWorkspace(
        f.workspace,
        f.renderer,
        () =>
          f.renderer.screen.captureText().includes("Selected identity:") &&
          !!f.renderer.screen.queryByRole("button", { name: "Read messages" }),
        "selected retained Library record",
      );
      assert.equal(
        f.renderer.screen.getByRole("textbox", { name: "Search session titles" }).node?.value,
        "Alpha",
      );
      assert.match(f.renderer.screen.captureText(), /alpha/u);
      assert.equal(f.workspace.session.snapshot?.profile.id, f.initial.runtime.profile.id);
      assert.equal(f.sends(), 0);
      assert.equal((await f.service.peer.getSessionMetadata?.("alpha"))?.revision, "1");
      await f.journey.click("button", "Close");
      await waitForNativeWorkspace(
        f.workspace,
        f.renderer,
        () =>
          f.renderer.screen.queryByRole("textbox", { name: "Message input" })?.node?.value ===
          "Unsent current draft",
        "retained current message draft",
      );
    } finally {
      await f.close();
    }
  },
);

void test(
  "global saved-session search discards replaced queries and closed owners",
  { timeout: 60000 },
  async () => {
    const f = await fixture(true);
    try {
      await f.journey.click("button", "Search");
      await f.query("@sessions Alpha");
      await waitForNativeWorkspace(
        f.workspace,
        f.renderer,
        () => f.reads.length === 1,
        "actual title read entry",
      );
      await f.query("@sessions Beta");
      assert.equal(f.reads.length, 1);
      await f.journey.click("button", "Close search");
      f.release();
      await f.firstCompleted;
      await f.journey.idle();
      assert.equal(f.renderer.screen.queryByRole("textbox", { name: "Scoped search" }), null);
      assert.equal(f.reads.length, 1);
      await f.journey.click("button", "Search");
      await f.query("@sessions Beta");
      await f.title("Beta saved work");
      assert.equal(f.renderer.screen.queryByRole("listitem", { name: "Alpha saved work" }), null);
      assert.equal(f.maximumActive(), 1);
      assert.equal(f.sends(), 0);
      await f.journey.click("button", "Close search");
    } finally {
      await f.close();
    }
  },
);

void test(
  "the Sessions rail lists the live session once its first entries are recorded",
  { timeout: 60000 },
  async () => {
    const f = await fixture();
    try {
      await waitForNativeWorkspace(
        f.workspace,
        f.renderer,
        () => f.renderer.screen.captureText().includes("Alpha saved work"),
        "rail lists saved sessions",
      );
      assert.doesNotMatch(f.renderer.screen.captureText(), /live-session/u);
      await f.service.journal.admit({
        scope: {
          identity: { ...f.service.identity, sessionId: "live-session" },
          clientId: "saved-client",
          submissionId: "saved-live",
        },
        payload: { text: "Recorded as the live session runs" },
      });
      // The rail only re-reads when the transcript gains an entry, never per render.
      f.workspace.updateSnapshot(
        {
          ...f.initial.runtime,
          transcript: [{ id: "user-1", kind: "user", status: "completed", content: "Hello" }],
        },
        f.initial.snapshotFrame,
        undefined,
        undefined,
      );
      await waitForNativeWorkspace(
        f.workspace,
        f.renderer,
        () => f.renderer.screen.captureText().includes("live-session"),
        "rail lists the recorded live session",
      );
    } finally {
      await f.close();
    }
  },
);

void test("Sessions rail coalesces entry and status refreshes but ignores streamed deltas", async () => {
  const f = await fixture();
  try {
    await waitForNativeWorkspace(
      f.workspace,
      f.renderer,
      () => f.renderer.screen.captureText().includes("Alpha saved work"),
      "initial rail catalogue",
    );
    assert.equal(f.railReads.length, 1);
    const update = (content: string, status: "running" | "completed" = "running") =>
      f.workspace.updateSnapshot(
        {
          ...f.initial.runtime,
          transcript: [{ id: "assistant-1", kind: "assistant", status, content }],
        },
        f.initial.snapshotFrame,
        undefined,
        undefined,
      );
    const release = f.holdRail();
    update("First entry");
    await f.journey.idle();
    assert.equal(f.railReads.length, 2, "an entry starts one catalogue read");
    for (let delta = 0; delta < 8; delta++) {
      update(`Streamed delta ${delta}`);
      await f.journey.idle();
      assert.equal(f.railReads.length, 2, "streaming must not overlap the held read");
    }
    release();
    await f.settleRail();
    assert.equal(f.railReads.length, 2, "content deltas must not queue another read");
    for (let delta = 8; delta < 16; delta++) {
      update(`Streamed delta ${delta}`);
      await f.journey.idle();
      assert.equal(f.railReads.length, 2, "settled content deltas must not read");
    }
    const releaseStatus = f.holdRail();
    update("Done", "completed");
    await f.journey.idle();
    assert.equal(f.railReads.length, 3, "a status change starts one read");
    update("More", "running");
    await f.journey.idle();
    update("Done again", "completed");
    await f.journey.idle();
    assert.equal(f.railReads.length, 3, "status changes coalesce behind the held read");
    releaseStatus();
    await f.settleRail();
    assert.equal(f.railReads.length, 4, "one coalesced read follows the held read");
    await f.journey.idle();
    assert.equal(f.railReads.length, 4);
    assert.ok(f.railReads.every((query) => query.title === ""));
    assert.equal(f.sends(), 0);
  } finally {
    await f.close();
  }
});
