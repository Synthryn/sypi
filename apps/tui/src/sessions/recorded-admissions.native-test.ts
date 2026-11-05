import assert from "node:assert/strict";
import test from "node:test";
import type { UIActionContext } from "sytui";
import type { UIActionHandler } from "@sytui/jsx";
import { Button } from "@sytui/react";
import type { testRender, ComponentTestRenderer } from "@sytui/testing";
import { createElement, Fragment } from "react";
import {
  baseCommandId,
  dispatchStale,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import {
  parseRecordedAdmissionPage,
  type RecordedAdmissionPage,
} from "../../../../packages/runtime/src/sessions/recorded-admissions.ts";
import {
  createRecordedAdmissionBrowser,
  type RecordedAdmissionsContext,
  type RecordedAdmissionSelection,
} from "./recorded-admissions.tsx";

const identity = {
  runtimeId: "saved-runtime",
  historyId: "saved-history",
  sessionId: "saved-session",
};
const initial = (): RecordedAdmissionsContext => ({
  identity,
  profileId: "current-profile",
  connectionId: "connection",
  generation: 1,
  connected: true,
  open: true,
});
const admission = (sequence: string, completion: "completed" | "incomplete" = "completed") => ({
  submissionId: `submission-${sequence}`,
  profileId: `stored-profile-${sequence}`,
  admissionSequence: sequence,
  completion,
});
const page = (
  cursor = "first-cut",
  nextCursor: string | null = "second-cut",
): RecordedAdmissionPage => ({
  identity,
  admissions:
    cursor === "second-cut" ? [admission("7")] : [admission("19", "incomplete"), admission("11")],
  cursor,
  nextCursor,
  metadataTiming: "current-records",
});
function transport(value: unknown) {
  const result = parseRecordedAdmissionPage(JSON.parse(JSON.stringify(value)));
  assert.ok(result, "synthetic transport must pass the real private DTO parser");
  return result;
}
type Renderer = ReturnType<typeof testRender>;
async function click(renderer: Renderer, name: string) {
  const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
  assert.ok(receipt.ok);
  assert.equal(receipt.value.pointer?.activated, true, `actual pointer activation: ${name}`);
  await renderer.user.idle();
}
function nativeRow(renderer: Renderer, nodeId: string | null) {
  const placement = renderer.native.applied.geometry?.placements.find(
    (entry) => entry.node === nodeId,
  );
  assert.ok(placement?.clippedRect, "the row must have applied native geometry");
  const frame = renderer.native.applied.nativeFrame;
  assert.ok(frame, "the row must have actual native paint");
  const rect = placement.clippedRect;
  return frame.spans
    .filter(
      (span) =>
        span.row === rect.row &&
        span.column < rect.column + rect.width &&
        span.column + span.width > rect.column,
    )
    .toSorted((a, b) => a.column - b.column)
    .map((span) => span.text)
    .join("");
}
async function focus(renderer: Renderer, nodeId: string | null) {
  assert.ok(nodeId);
  for (let step = 0; step < 16 && renderer.screen.queryFocused() !== nodeId; step++)
    assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
  assert.equal(
    renderer.screen.queryFocused(),
    nodeId,
    "public Tab input must focus the actual row",
  );
}

void test("user pages saved admissions and explicitly chooses verified messages", async () => {
  const requests: (string | undefined)[] = [];
  const chosen: RecordedAdmissionSelection[] = [];
  let textReads = 0;
  let effects = 0;
  const peer = {
    async pageRecordedAdmissions(requestIdentity: typeof identity, cursor?: string) {
      assert.deepEqual(requestIdentity, identity);
      requests.push(cursor);
      return transport(page(cursor, cursor === "second-cut" ? null : "second-cut"));
    },
    pageRecordedMessages() {
      textReads++;
      throw new Error("text reads are not metadata browsing");
    },
    submitMessage() {
      effects++;
      throw new Error("metadata browsing must not execute effects");
    },
  };
  const browser = createRecordedAdmissionBrowser(
    initial,
    peer,
    (value) => chosen.push(value),
    () => {},
  );
  const draft = { text: "keep my draft", activeSubmission: "active" };
  const { renderer, registry } = renderViewSpied(browser.source, {
    viewport: { columns: 80, rows: 24 },
  });
  try {
    await renderer.user.idle();
    assert.deepEqual(requests, [], "mount must not fetch metadata or text");
    assert.ok(
      renderer.screen.getByRole("button", { name: "Refresh" }).nodeId,
      "the lowered native Refresh button is mounted",
    );
    assert.ok(
      mountedAction(registry, "recordedAdmissions.refresh"),
      "the handler is owned by the mounted native button, not its React element",
    );
    await click(renderer, "Refresh");
    await browser.source.whenIdle();
    assert.deepEqual(requests, [undefined]);
    const newest = renderer.screen.getByRole("listitem", {
      name: "Admission 19 · incomplete · stored-profile-19",
    });
    assert.match(nativeRow(renderer, newest.nodeId), /Admission 19/u);
    const older = renderer.screen.getByRole("listitem", {
      name: "Admission 11 · completed · stored-profile-11",
    });
    const pointer = await renderer.user.clickTarget(older);
    assert.ok(pointer.ok);
    assert.equal(
      baseCommandId(pointer.value.command?.commandId),
      "recordedAdmissions.row.1",
      "semantic row command, not raw descendant hit identity",
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Submission: submission-11/u);
    assert.deepEqual(chosen, [], "selection alone never opens text");
    await focus(renderer, older.nodeId);
    const home = await renderer.user.keyboard({ key: "Home" });
    assert.ok(home.ok);
    assert.equal(baseCommandId(home.value.command?.commandId), "recordedAdmissions.first");
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Submission: submission-19/u);
    await focus(
      renderer,
      renderer.screen.getByRole("listitem", {
        name: "Admission 19 · incomplete · stored-profile-19",
      }).nodeId,
    );
    const end = await renderer.user.keyboard({ key: "End" });
    assert.ok(end.ok);
    assert.equal(baseCommandId(end.value.command?.commandId), "recordedAdmissions.last");
    await renderer.user.idle();
    await click(renderer, "Read selected");
    assert.deepEqual(chosen, [
      {
        identity,
        submissionId: "submission-11",
        profileId: "stored-profile-11",
        admissionSequence: "11",
      },
    ]);
    assert.ok((await renderer.user.resize({ columns: 60, rows: 18 })).ok);
    await renderer.user.idle();
    await click(renderer, "Next");
    await browser.source.whenIdle();
    assert.deepEqual(requests, [undefined, "second-cut"]);
    assert.match(
      nativeRow(
        renderer,
        renderer.screen.getByRole("listitem", {
          name: "Admission 7 · completed · stored-profile-7",
        }).nodeId,
      ),
      /Admission 7/u,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "Read selected" }).node?.state.disabled,
      true,
    );
    await click(renderer, "Back");
    await browser.source.whenIdle();
    assert.deepEqual(
      requests,
      [undefined, "second-cut", "first-cut"],
      "Back reuses returned current cursor, not a new initial request",
    );
    assert.deepEqual(draft, { text: "keep my draft", activeSubmission: "active" });
    assert.equal(textReads, 0);
    assert.equal(effects, 0);
  } finally {
    renderer.dispose();
    browser.dispose();
  }
});

void test("saved admission browser fences stale owners and preserves pending controls", async () => {
  let context = initial();
  const pending: {
    resolve: (value: RecordedAdmissionPage) => void;
    reject: (cause: Error) => void;
  }[] = [];
  const last = () => {
    const value = pending.at(-1);
    assert.ok(value);
    return value;
  };
  let closes = 0;
  let stopped = "";
  const chosen: RecordedAdmissionSelection[] = [];
  const browser = createRecordedAdmissionBrowser(
    () => context,
    {
      pageRecordedAdmissions: () =>
        new Promise<RecordedAdmissionPage>((resolve, reject) => pending.push({ resolve, reject })),
    },
    (value) => chosen.push(value),
    () => closes++,
    () =>
      createElement(
        Fragment,
        null,
        createElement(
          Button<{ label: string; commandId: string }>,
          { label: "Stop current task", commandId: "task.stop" },
          "Stop",
        ),
        createElement(OwnedAction, {
          commandId: "task.stop",
          onAction: () => {
            stopped = "exact-active-task";
          },
        }),
      ),
  );
  let staleRefresh:
    | { action: UIActionContext; scene: ComponentTestRenderer["scene"]; handler: UIActionHandler }
    | undefined;
  let staleRead: typeof staleRefresh;
  const { renderer, registry } = renderViewSpied(
    browser.source,
    { viewport: { columns: 60, rows: 18 } },
    (commandId, handler) => {
      const base = baseCommandId(commandId);
      if (base !== "recordedAdmissions.refresh" && base !== "recordedAdmissions.read")
        return handler;
      return (action) => {
        const captured = { action, scene: renderer.scene, handler };
        if (base === "recordedAdmissions.refresh") staleRefresh = captured;
        else staleRead = captured;
        return handler(action);
      };
    },
  );
  async function idle() {
    await renderer.user.idle();
    await browser.source.whenIdle();
  }
  try {
    await click(renderer, "Refresh");
    const cancelled = last();
    await click(renderer, "Back");
    cancelled.resolve(transport(page()));
    await idle();
    assert.equal(
      renderer.screen.queryByRole("listitem", {
        name: "Admission 19 · incomplete · stored-profile-19",
      }),
      null,
    );
    await click(renderer, "Refresh");
    const closed = last();
    await click(renderer, "Stop current task");
    assert.equal(stopped, "exact-active-task");
    await click(renderer, "Close");
    assert.equal(closes, 1);
    closed.resolve(transport(page()));
    await idle();
    browser.reopen();
    await idle();
    assert.ok(staleRefresh);
    const beforeStale = pending.length;
    await dispatchStale(() => staleRefresh?.handler(staleRefresh.action));
    const lateRefresh = await registry.dispatch(staleRefresh.scene, staleRefresh.action.nodeId, {
      kind: "keyboard",
      key: "Enter",
    });
    assert.equal(lateRefresh.ok, false, "a late dispatch for the previous Refresh is refused");
    await idle();
    assert.equal(pending.length, beforeStale);
    await click(renderer, "Refresh");
    last().resolve(transport(page()));
    await idle();
    const olderTarget = renderer.screen.getByRole("listitem", {
      name: "Admission 11 · completed · stored-profile-11",
    });
    const olderReceipt = await renderer.user.clickTarget(olderTarget);
    assert.ok(olderReceipt.ok);
    assert.equal(baseCommandId(olderReceipt.value.command?.commandId), "recordedAdmissions.row.1");
    assert.equal(olderReceipt.value.pointer?.activated, true);
    await idle();
    await click(renderer, "Read selected");
    assert.equal(chosen.length, 1, "permitted control must confirm an actual selected row");
    assert.ok(staleRead);
    assert.ok(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", {
            name: "Admission 19 · incomplete · stored-profile-19",
          }),
        )
      ).ok,
    );
    await idle();
    await dispatchStale(() => staleRead?.handler(staleRead.action));
    const lateRead = await registry.dispatch(staleRead.scene, staleRead.action.nodeId, {
      kind: "keyboard",
      key: "Enter",
    });
    assert.equal(lateRead.ok, false, "a late dispatch for the previous Read is refused");
    assert.equal(chosen.length, 1, "old confirmation cannot confirm a replacement selection");
    await click(renderer, "Next");
    const cancelledNext = last();
    await click(renderer, "Back");
    cancelledNext.resolve(transport(page("second-cut", null)));
    await idle();
    assert.match(renderer.screen.captureText(), /Submission: submission-19/u);
    assert.equal(
      renderer.screen.queryByRole("listitem", {
        name: "Admission 7 · completed · stored-profile-7",
      }),
      null,
      "cancelled continuation must not replace the retained current page",
    );
    for (const boundary of [
      "profile",
      "session",
      "runtime",
      "history",
      "connection",
      "generation",
      "connected",
      "open",
    ] as const) {
      context = initial();
      browser.refresh();
      await idle();
      await click(renderer, "Refresh");
      const request = last();
      context =
        boundary === "profile"
          ? { ...context, profileId: "other" }
          : boundary === "session"
            ? { ...context, identity: { ...identity, sessionId: "other" } }
            : boundary === "runtime"
              ? { ...context, identity: { ...identity, runtimeId: "other" } }
              : boundary === "history"
                ? { ...context, identity: { ...identity, historyId: "other" } }
                : boundary === "connection"
                  ? { ...context, connectionId: "other" }
                  : boundary === "generation"
                    ? { ...context, generation: 2 }
                    : boundary === "connected"
                      ? { ...context, connected: false }
                      : { ...context, open: false };
      browser.refresh();
      request.resolve(transport(page()));
      await idle();
      assert.doesNotMatch(renderer.screen.captureText(), /stored-profile-19/u);
    }
    context = initial();
    browser.refresh();
    await idle();
    const beforeDeferred = pending.length;
    const deferred = browser.load();
    context = { ...context, profileId: "revoked" };
    await deferred;
    assert.equal(
      pending.length,
      beforeDeferred,
      "pre-defer context revocation prevents the RPC itself",
    );
    context = initial();
    browser.refresh();
    await idle();
    await click(renderer, "Refresh");
    last().resolve(transport({ ...page(), admissions: [], nextCursor: null }));
    await idle();
    assert.match(renderer.screen.captureText(), /No canonical admissions/u);
    await click(renderer, "Refresh");
    last().resolve({ ...page(), admissions: [admission("11"), admission("19")] });
    await idle();
    assert.match(renderer.screen.captureText(), /Invalid saved admission response/u);
    assert.doesNotMatch(renderer.screen.captureText(), /stored-profile-19/u);
    await click(renderer, "Refresh");
    last().reject(new Error("private transport secret"));
    await idle();
    assert.match(renderer.screen.captureText(), /could not be read/u);
    assert.doesNotMatch(renderer.screen.captureText(), /private transport secret/u);
    await click(renderer, "Refresh");
    const disposed = last();
    browser.dispose();
    disposed.resolve(transport(page()));
    await renderer.user.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /stored-profile-19/u);
  } finally {
    renderer.dispose();
    browser.dispose();
  }
  const legacy = createRecordedAdmissionBrowser(
    initial,
    {},
    () => assert.fail("legacy must not select"),
    () => {},
  );
  const legacyRenderer = renderView(legacy.source, {
    viewport: { columns: 60, rows: 18 },
  });
  try {
    await click(legacyRenderer, "Refresh");
    await legacy.source.whenIdle();
    assert.match(legacyRenderer.screen.captureText(), /unsupported by this connection/u);
    await click(legacyRenderer, "Close");
  } finally {
    legacyRenderer.dispose();
    legacy.dispose();
  }
});
