import assert from "node:assert/strict";
import test from "node:test";
import type { UIActionContext } from "sytui";
import { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import {
  parseRecordedSessionFilterPage,
  type RecordedSessionFilterPage,
} from "../../../../packages/runtime/src/sessions/recorded-session-filters.ts";
import type { SessionFilter } from "../../../../packages/runtime/src/storage/session-filter-pages.ts";
import {
  createRecordedSessionFilters,
  type RecordedSessionFiltersContext,
} from "./recorded-session-filters.tsx";

const initial = (): RecordedSessionFiltersContext => ({
  connectionId: "connection",
  profileId: "current-profile",
  generation: 1,
  connected: true,
  open: true,
});
function page(filter: SessionFilter, cursor = "cut-1", legacy = false): RecordedSessionFilterPage {
  const second = cursor === "cut-2";
  const parsed = parseRecordedSessionFilterPage({
    scope: { runtimeId: "runtime", historyId: "history" },
    filter,
    cursor,
    nextCursor: second || legacy ? null : "cut-2",
    metadataTiming: "current-records",
    sessions: Array.from({ length: second || legacy ? 1 : 32 }, (_, index) => ({
      identity: {
        runtimeId: "runtime",
        historyId: "history",
        sessionId: second ? "older-session" : `session-${String(99 - index)}`,
      },
      submissionId: second ? "older-submission" : `submission-${index}`,
      admissionSequence: second ? "2" : String(100 - index),
      profileId: legacy ? null : (filter.profileId ?? "saved-profile"),
      recovery: filter.recovery ?? "completed",
    })),
  });
  assert.ok(parsed, "peer fixture satisfies the production DTO parser");
  return parsed;
}
type Renderer = ReturnType<typeof testRender>;
async function idle(renderer: Renderer) {
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok((await renderer.user.idle()).ok);
}
async function click(renderer: Renderer, name: string) {
  const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
  assert.ok(receipt.ok);
  assert.equal(receipt.value.pointer?.activated, true);
  await idle(renderer);
}
async function enter(renderer: Renderer, value: string) {
  assert.ok(
    (
      await renderer.user.clickTarget(
        renderer.screen.getByRole("textbox", { name: "Saved profile ID (empty means All)" }),
      )
    ).ok,
  );
  assert.ok((await renderer.user.fill(value)).ok);
  await idle(renderer);
}
async function keyboardActivate(renderer: Renderer, name: string) {
  const target = renderer.screen.getByRole("button", { name }).nodeId;
  for (let tabs = 0; tabs < 20 && renderer.screen.queryFocused() !== target; tabs++)
    assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
  assert.equal(renderer.screen.queryFocused(), target);
  assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
  await idle(renderer);
}

void test("saved session filters find matching owners across pages without replay", async () => {
  const requests: { filter: SessionFilter; cursor?: string }[] = [];
  const reads: unknown[] = [];
  let context = initial();
  const component = createRecordedSessionFilters(
    () => context,
    {
      pageFilteredRecordedSessions: async (filter, cursor) => {
        requests.push({ filter: { ...filter }, ...(cursor === undefined ? {} : { cursor }) });
        return page(filter, cursor);
      },
      pageRecordedMessages: async (identity, selection) => {
        reads.push({ identity, selection });
        return {
          identity,
          status: "available",
          submissionId: "older-submission",
          profileId: "\uFEFF Saved ",
          admissionSequence: "2",
          messages: [
            {
              sequence: "3",
              kind: "assistant-message",
              offset: 0,
              text: "EXACT-SAVED-ANSWER",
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
    await enter(renderer, "\uFEFF Saved ");
    await click(renderer, "Recovery: All");
    for (const label of ["pending", "outcome-unknown", "completed", "terminal", "All"])
      await click(renderer, `Recovery: ${label}`);
    assert.ok(renderer.screen.getByRole("button", { name: "Recovery: pending" }));
    assert.equal(requests.length, 0, "typing and every recovery choice do not query");
    await keyboardActivate(renderer, "Apply/Refresh");
    assert.deepEqual(requests[0], { filter: { profileId: "\uFEFF Saved ", recovery: "pending" } });
    assert.ok(renderer.screen.getByRole("listitem", { name: /session-99/u }));
    await click(renderer, "Next");
    assert.deepEqual(requests.at(-1), {
      filter: { profileId: "\uFEFF Saved ", recovery: "pending" },
      cursor: "cut-2",
    });
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", { name: /older-session/u }),
        )
      ).ok,
    );
    await idle(renderer);
    assert.match(renderer.screen.captureText(), /Admission: 2/u);
    assert.equal(reads.length, 0, "selection never reads");
    await click(renderer, "Read selected");
    assert.equal(reads.length, 0, "reader opening never loads");
    await click(renderer, "Load");
    assert.deepEqual(reads, [
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "older-session" },
        selection: { submissionId: "older-submission" },
      },
    ]);
    assert.match(renderer.screen.captureText(), /EXACT-SAVED-ANSWER/u);
    await click(renderer, "Close");
    assert.equal(
      renderer.screen.getByRole("listitem", { name: /older-session/u }).node?.state.selected,
      true,
    );
    await click(renderer, "Previous");
    assert.equal(requests.at(-1)?.cursor, "cut-1");
    await click(renderer, "Previous recovery");
    assert.equal(requests.length, 3);
    await click(renderer, "Clear All");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Saved profile ID (empty means All)" }).node
        ?.value,
      "",
    );
    assert.equal(renderer.screen.queryByRole("listitem", { name: /session-99/u }), null);
    assert.equal(requests.length, 3, "Clear All is explicit reset, not hidden query");
    await click(renderer, "Apply/Refresh");
    assert.deepEqual(requests.at(-1), { filter: { profileId: null, recovery: null } });
    assert.equal(reads.length, 1, "filter navigation has no producer or read effects");
    // A semantic row may be offscreen after paging; navigate before pointing at it.
    const visible = Array.from({ length: 32 }, (_, index) => ({
      index,
      row: renderer.screen.getByRole("listitem", { name: `session-${99 - index} · completed` }),
    })).find(({ row }) => {
      const bounds = row.node?.bounds;
      return bounds && bounds.width > 0 && bounds.height > 0;
    });
    assert.ok(visible, "a public List row must have visible cell bounds");
    const visibleClick = await renderer.user.clickTarget(visible.row);
    assert.ok(visibleClick.ok);
    assert.equal(
      visibleClick.value.command?.commandId,
      `recordedSessionFilters.row.${visible.index}`,
    );
    await idle(renderer);
    const visibleId = renderer.screen.getByRole("listitem", {
      name: visible.row.name ?? "",
    }).nodeId;
    assert.ok(visibleId);
    for (let tabs = 0; tabs < 20 && renderer.screen.queryFocused() !== visibleId; tabs++)
      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    assert.equal(renderer.screen.queryFocused(), visibleId);
    const home = await renderer.user.keyboard({ key: "Home" });
    assert.ok(home.ok);
    assert.equal(home.value.command?.commandId, "selection.first");
    await idle(renderer);
    const savedRow = renderer.screen.getByRole("listitem", { name: /session-99/u });
    assert.ok(
      savedRow.node?.bounds,
      JSON.stringify({
        name: savedRow.name,
        bounds: savedRow.node?.bounds,
        text: renderer.screen.captureText().slice(0, 2000),
      }),
    );
    assert.match(renderer.screen.captureText(), /session-99 · completed/u);
    const rowClick = await renderer.user.clickTarget(savedRow);
    assert.ok(
      rowClick.ok,
      rowClick.ok
        ? "Native row pointing must succeed"
        : JSON.stringify({
            code: rowClick.error.code,
            operation: rowClick.error.operation,
            bounds: savedRow.node?.bounds,
          }),
    );
    assert.equal(rowClick.value.command?.commandId, "recordedSessionFilters.row.0");
    assert.equal(rowClick.value.pointer?.activated, true);
    await idle(renderer);
    assert.equal(
      renderer.screen.getByRole("listitem", { name: /session-99/u }).node?.state.selected,
      true,
      "Pointing selects the first saved session",
    );
    assert.match(renderer.screen.captureText(), /Submission: submission-0/u);
    assert.match(renderer.screen.captureText(), /Admission: 100/u);
    await click(renderer, "Read selected");
    const loadOrigin = component
      .getActionOrigins()
      .find((entry) => entry.commandId === "recordedMessages.load");
    assert.ok(loadOrigin);
    // Synthetic dispatch isolates closure before the reader's queued peer-call microtask.
    component.actions["recordedMessages.load"]?.({
      ...loadOrigin,
      inputRoute: "pointer",
    } as UIActionContext);
    context = { ...context, open: false };
    await idle(renderer);
    assert.equal(
      reads.length,
      1,
      "a freshly closed context refuses the queued read without outer refresh",
    );
  } finally {
    renderer.dispose();
    component.dispose();
  }
});

void test("saved session filters reject stale owners and preserve compact input routes", async () => {
  for (const columns of [80, 40]) {
    let context = initial();
    let closes = 0;
    const requests: {
      filter: SessionFilter;
      resolve: (value: RecordedSessionFilterPage) => void;
      reject: (error: Error) => void;
    }[] = [];
    let reads = 0;
    const component = createRecordedSessionFilters(
      () => context,
      {
        pageFilteredRecordedSessions: (filter) =>
          new Promise((resolve, reject) =>
            requests.push({ filter: { ...filter }, resolve, reject }),
          ),
        pageRecordedMessages: async () => {
          reads++;
          throw new Error("unexpected reader");
        },
      },
      () => {
        closes++;
      },
    );
    const renderer = renderView(component.source, {
      viewport: { columns, rows: 24 },
      actions: component.actions,
    });
    try {
      await enter(renderer, "first");
      await keyboardActivate(renderer, "Apply/Refresh");
      const origin = component
        .getActionOrigins()
        .find((entry) => entry.commandId === "recordedSessionFilters.apply");
      assert.ok(origin);
      assert.equal(
        origin.nodeId,
        renderer.screen.getByRole("button", { name: "Apply/Refresh" }).nodeId,
      );
      const stale = { ...origin, inputRoute: "pointer" } as UIActionContext;
      await enter(renderer, "second");
      requests[0]?.resolve(page({ profileId: "first", recovery: null }));
      await idle(renderer);
      assert.equal(
        renderer.screen.queryByRole("listitem", { name: /session-99/u }),
        null,
        "draft edits fence pending responses",
      );
      component.actions["recordedSessionFilters.apply"]?.(stale);
      await idle(renderer);
      assert.equal(requests.length, 1, "old rendered actions cannot query a new draft");
      await click(renderer, "Apply/Refresh");
      assert.deepEqual(requests[1]?.filter, { profileId: "second", recovery: null });
      context = { ...context, generation: 2, profileId: "replacement" };
      component.refresh();
      requests[1]?.resolve(page({ profileId: "second", recovery: null }));
      await idle(renderer);
      assert.equal(renderer.screen.queryByRole("listitem", { name: /session-99/u }), null);
      await keyboardActivate(renderer, "Apply/Refresh");
      requests[2]?.reject(new Error("PRIVATE-ERROR-MUST-NOT-PAINT"));
      await idle(renderer);
      assert.match(renderer.screen.captureText(), /Session filters failed/u);
      assert.doesNotMatch(renderer.screen.captureText(), /PRIVATE-ERROR/u);
      await click(renderer, "Apply/Refresh");
      requests[3]?.resolve(page({ profileId: null, recovery: null }, "cut-1", true));
      await idle(renderer);
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("listitem", { name: /session-99/u }),
          )
        ).ok,
      );
      await idle(renderer);
      assert.match(renderer.screen.captureText(), /metadata only/u);
      const read = renderer.screen.getByRole("button", { name: "Read selected" });
      component.actions["recordedSessionFilters.read"]?.({
        commandId: "recordedSessionFilters.read",
        nodeId: read.nodeId,
        inputRoute: "pointer",
      } as UIActionContext);
      assert.equal(reads, 0, "legacy null profile cannot borrow current profile");
      await click(renderer, "Apply/Refresh");
      context = { ...context, connected: false };
      component.refresh();
      requests[4]?.resolve(page({ profileId: null, recovery: null }));
      await idle(renderer);
      assert.equal(renderer.screen.queryByRole("listitem", { name: /session-99/u }), null);
      context = { ...context, connected: true };
      component.refresh();
      await idle(renderer);
      await click(renderer, "Apply/Refresh");
      await click(renderer, "Close");
      assert.equal(closes, 1);
      requests[5]?.resolve(page({ profileId: null, recovery: null }));
      await idle(renderer);
      assert.equal(renderer.screen.queryByRole("listitem", { name: /session-99/u }), null);
      component.reopen();
      await idle(renderer);
      await click(renderer, "Apply/Refresh");
      requests[6]?.resolve(page({ profileId: null, recovery: null }));
      await idle(renderer);
      assert.ok(
        renderer.screen.getByRole("listitem", { name: /session-99/u }),
        "permitted reopened control still works",
      );
    } finally {
      renderer.dispose();
      component.dispose();
    }
    const unsupported = createRecordedSessionFilters(initial, {}, () => {});
    const legacyRenderer = renderView(unsupported.source, {
      viewport: { columns, rows: 24 },
      actions: unsupported.actions,
    });
    try {
      await click(legacyRenderer, "Apply/Refresh");
      assert.match(legacyRenderer.screen.captureText(), /unsupported/u);
      assert.equal(legacyRenderer.screen.queryByRole("listitem", { name: /session/u }), null);
    } finally {
      legacyRenderer.dispose();
      unsupported.dispose();
    }
  }
});
