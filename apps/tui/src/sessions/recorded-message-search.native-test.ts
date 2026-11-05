import assert from "node:assert/strict";
import test from "node:test";
import type { UIActionContext } from "sytui";
import { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import {
  parseRecordedMessageSearchPage,
  type RecordedMessageSearchPage,
} from "../../../../packages/runtime/src/sessions/recorded-message-search.ts";
import {
  createRecordedMessageSearch,
  type RecordedMessageSearchContext,
} from "./recorded-message-search.tsx";

const initial = (): RecordedMessageSearchContext => ({
  connectionId: "connection",
  profileId: "current-profile",
  generation: 1,
  connected: true,
  open: true,
});
function page(query = "needle", cursor = "cut-1", second = false): RecordedMessageSearchPage {
  const value = {
    scope: { runtimeId: "runtime", historyId: "history" },
    query,
    cursor,
    nextCursor: second ? null : "cut-2",
    hits: Array.from({ length: second ? 1 : 8 }, (_, index) => ({
      identity: {
        runtimeId: "runtime",
        historyId: "history",
        sessionId: second ? "older-session" : `session-${index}`,
      },
      submissionId: second ? "older-submission" : `submission-${index}`,
      profileId: "saved-profile",
      admissionSequence: second ? "2" : "10",
      messageSequence: String(second ? 3 : 30 - index),
      kind: "assistant-message",
      excerpt: `${query} saved answer`,
      excerptTruncated: false,
    })),
  };
  const parsed = parseRecordedMessageSearchPage(JSON.parse(JSON.stringify(value)));
  assert.ok(parsed, "encoded peer fixture must satisfy the production DTO parser");
  return parsed;
}
type Renderer = ReturnType<typeof testRender>;
async function click(renderer: Renderer, name: string) {
  const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
  assert.ok(receipt.ok);
  assert.equal(receipt.value.pointer?.activated, true);
  await renderer.user.idle();
}
async function enter(renderer: Renderer, value: string) {
  assert.ok(
    (
      await renderer.user.clickTarget(
        renderer.screen.getByRole("textbox", { name: "Saved text query" }),
      )
    ).ok,
  );
  assert.ok((await renderer.user.fill(value)).ok);
  await renderer.user.idle();
}
async function keyboardActivate(renderer: Renderer, name: string) {
  const target = renderer.screen.getByRole("button", { name }).nodeId;
  for (let tabs = 0; tabs < 20 && renderer.screen.queryFocused() !== target; tabs++)
    assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
  assert.equal(renderer.screen.queryFocused(), target);
  assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
  await renderer.user.idle();
}

void test("saved message search finds older exact admissions without replay", async () => {
  const requests: { query: string; cursor?: string }[] = [];
  const reads: unknown[] = [];
  const component = createRecordedMessageSearch(
    initial,
    {
      searchRecordedMessages: async (query, cursor) => {
        requests.push({ query, ...(cursor === undefined ? {} : { cursor }) });
        return page(query, cursor, cursor === "cut-2");
      },
      pageRecordedMessages: async (identity, selection) => {
        reads.push({ identity, selection });
        return {
          identity,
          status: "available",
          submissionId: "older-submission",
          profileId: "saved-profile",
          admissionSequence: "2",
          messages: [
            {
              sequence: "3",
              kind: "assistant-message",
              offset: 0,
              text: "EXACT-OLDER-SAVED-ANSWER",
              final: true,
            },
          ],
          cursor: "reader-cut",
          nextCursor: null,
        };
      },
    },
    () => {},
  );
  const renderer = renderView(component.source, {
    viewport: { columns: 80, rows: 24 },
    actions: component.actions,
  });
  try {
    await enter(renderer, "needle");
    assert.equal(requests.length, 0, "draft editing must not search");
    await keyboardActivate(renderer, "Search");
    await component.source.whenIdle();
    for (let index = 0; index < 8; index++)
      assert.ok(
        renderer.screen.getByRole("listitem", { name: new RegExp(`session-${index} ·`, "u") }),
      );
    await click(renderer, "Next page");
    assert.deepEqual(requests, [{ query: "needle" }, { query: "needle", cursor: "cut-2" }]);
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", { name: /older-session/u }),
        )
      ).ok,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /saved-profile/u);
    assert.match(renderer.screen.captureText(), /Admission: 2/u);
    await click(renderer, "Read selected");
    assert.equal(reads.length, 0, "opening a reader does not read or replay");
    await click(renderer, "Load");
    assert.deepEqual(reads, [
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "older-session" },
        selection: { submissionId: "older-submission" },
      },
    ]);
    assert.match(renderer.screen.captureText(), /EXACT-OLDER-SAVED-ANSWER/u);
    await click(renderer, "Close");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Saved text query" }).node?.value,
      "needle",
    );
    assert.equal(
      renderer.screen.getByRole("listitem", { name: /older-session/u }).node?.state.selected,
      true,
    );
    await click(renderer, "Previous page");
    assert.deepEqual(requests.at(-1), { query: "needle", cursor: "cut-1" });
    assert.equal(reads.length, 1);
    await enter(renderer, "\uFEFFneedle");
    await click(renderer, "Search");
    assert.deepEqual(
      requests.at(-1),
      { query: "\uFEFFneedle" },
      "a leading BOM is meaningful literal query text",
    );
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", { name: /session-0 ·/u }),
        )
      ).ok,
    );
    await renderer.user.idle();
    assert.match(
      renderer.screen.captureText(),
      /needle saved answer/u,
      "the exact-query response remains selectable and visible",
    );
  } finally {
    renderer.dispose();
    component.dispose();
  }
});

void test("saved message search fences stale owners and keeps compact controls reachable", async () => {
  for (const columns of [80, 40]) {
    let context = initial();
    let closed = 0;
    let reads = 0;
    const requests: {
      query: string;
      resolve: (page: RecordedMessageSearchPage) => void;
      reject: (error: Error) => void;
    }[] = [];
    const component = createRecordedMessageSearch(
      () => context,
      {
        searchRecordedMessages: (query) =>
          new Promise((resolve, reject) => requests.push({ query, resolve, reject })),
        pageRecordedMessages: async () => {
          reads++;
          throw new Error("Closed owner must not dispatch a saved read");
        },
      },
      () => {
        closed++;
      },
    );
    const renderer = renderView(component.source, {
      viewport: { columns, rows: 24 },
      actions: component.actions,
    });
    try {
      await enter(renderer, "needle");
      await click(renderer, "Search");
      assert.equal(requests.length, 1);
      const origin = component
        .getActionOrigins()
        .find((entry) => entry.commandId === "recordedMessageSearch.search");
      assert.ok(origin);
      assert.equal(origin.nodeId, renderer.screen.getByRole("button", { name: "Search" }).nodeId);
      const stale = { ...origin, inputRoute: "pointer" } as UIActionContext;
      context = { ...context, generation: 2 };
      component.refresh();
      await renderer.user.idle();
      component.actions["recordedMessageSearch.search"]?.(stale);
      await renderer.user.idle();
      assert.equal(requests.length, 1, "old owner's action cannot dispatch on its replacement");
      requests[0]?.resolve(page());
      await renderer.user.idle();
      assert.equal(renderer.screen.queryByRole("listitem", { name: /session-0/u }), null);
      await enter(renderer, "current");
      await click(renderer, "Search");
      requests[1]?.reject(new Error("PRIVATE-ERROR-MUST-NOT-PAINT"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok((await renderer.user.idle()).ok);
      assert.match(renderer.screen.captureText(), /Saved search failed; Search to retry\./u);
      assert.doesNotMatch(renderer.screen.captureText(), /PRIVATE-ERROR/u);
      await keyboardActivate(renderer, "Search");
      assert.equal(requests.length, 3, "permitted current Search remains reachable after error");
      const currentRequest = requests[2];
      assert.ok(currentRequest);
      assert.equal(currentRequest.query, "current");
      currentRequest.resolve(page(currentRequest.query));
      await new Promise<void>((resolve) => setImmediate(resolve));
      const currentIdle = await renderer.user.idle();
      const witness = () =>
        JSON.stringify({
          viewport: { columns, rows: 24 },
          query: renderer.screen.getByRole("textbox", { name: "Saved text query" }).node?.value,
          text: renderer.screen.captureText().slice(0, 2000),
        });
      assert.ok(currentIdle.ok, witness());
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          unsubscribe();
          reject(new Error(`Current saved search page unavailable: ${witness()}`));
        }, 5000);
        const check = () => {
          if (
            /Select a match/u.test(renderer.screen.captureText()) &&
            renderer.screen.queryByRole("listitem", { name: /session-0/u })
          ) {
            clearTimeout(timeout);
            unsubscribe();
            resolve();
          }
        };
        const unsubscribe = component.source.subscribe(() => {
          setImmediate(check);
        });
        check();
      });
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", { name: /session-0/u }),
          )
        ).ok,
      );
      await renderer.user.idle();
      await click(renderer, "Read selected");
      const loadOrigin = component
        .getActionOrigins()
        .find((entry) => entry.commandId === "recordedMessages.load");
      assert.ok(loadOrigin);
      // Synthetic activation isolates the queued-read race; the preceding case proves native Load.
      component.actions["recordedMessages.load"]?.({
        ...loadOrigin,
        inputRoute: "pointer",
      } as UIActionContext);
      context = { ...context, open: false };
      await Promise.resolve();
      await renderer.user.idle();
      assert.equal(
        reads,
        0,
        "fresh closure before the queued Load dispatch prevents its RPC without an outer refresh",
      );
      context = { ...context, open: true };
      component.refresh();
      await renderer.user.idle();
      await enter(renderer, "current");
      await click(renderer, "Search");
      assert.equal(requests.length, 4);
      await click(renderer, "Close");
      assert.equal(closed, 1, "Close remains reachable during pending work");
      requests[3]?.resolve(page("current"));
      await renderer.user.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /current saved answer/u);
    } finally {
      renderer.dispose();
      component.dispose();
    }
  }
});
