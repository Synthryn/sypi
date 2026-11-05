import assert from "node:assert/strict";
import test from "node:test";
import type { UIActionContext } from "sytui";
import type { UIActionHandler } from "@sytui/jsx";
import { Button, useRenderContext } from "@sytui/react";
import type { ComponentTestRenderer } from "@sytui/testing";
import { createElement, Fragment } from "react";
import {
  baseCommandId,
  dispatchStale,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { EmbeddableView } from "../presentation/react-bridge.tsx";
import {
  parseRecordedMessagePage,
  type RecordedMessagePage,
} from "../../../../packages/runtime/src/sessions/recorded-messages.ts";
import {
  createRecordedMessagesViewer,
  type RecordedMessagesContext,
} from "./recorded-messages.tsx";

const identity = {
  runtimeId: "saved-runtime",
  historyId: "saved-history",
  sessionId: "saved-session",
};
const initial = (): RecordedMessagesContext => ({
  identity,
  connectionId: "connection",
  profileId: "current-profile",
  generation: 1,
  connected: true,
  open: true,
});
const page = (
  text: string,
  cursor = "first-cut",
  nextCursor: string | null = null,
): RecordedMessagePage => ({
  identity,
  status: "available",
  submissionId: "saved-submission",
  profileId: "saved-profile",
  admissionSequence: "17",
  messages: [{ sequence: "18", kind: "assistant-message", offset: 0, text, final: true }],
  cursor,
  nextCursor,
});
function transport(value: unknown): RecordedMessagePage {
  const parsed = parseRecordedMessagePage(JSON.parse(JSON.stringify(value)));
  assert.ok(parsed, "encoded synthetic transport must satisfy the real private parser");
  return parsed;
}

void test("selected admission reader verifies the expected stored owner before exposing text", async () => {
  let context: RecordedMessagesContext = {
    ...initial(),
    submissionId: "saved-submission",
    expectedProfileId: "saved-profile",
    expectedAdmissionSequence: "17",
  };
  const requests: {
    selection: { submissionId: string; cursor?: string } | undefined;
    resolve: (value: RecordedMessagePage) => void;
  }[] = [];
  const reader = createRecordedMessagesViewer(
    () => context,
    {
      pageRecordedMessages: (_identity, selection) =>
        new Promise<RecordedMessagePage>((resolve) => requests.push({ selection, resolve })),
    },
    () => {},
  );
  const renderer = renderView(reader.source, { viewport: { columns: 80, rows: 24 } });
  async function idle() {
    await renderer.user.idle();
    await reader.source.whenIdle();
  }
  async function load() {
    const receipt = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Load" }),
    );
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    await idle();
    const request = requests.at(-1);
    assert.ok(request);
    assert.deepEqual(request.selection, { submissionId: "saved-submission" });
    return request;
  }
  try {
    assert.equal(requests.length, 0);
    assert.deepEqual(
      renderer.output.interaction.commandTargets
        .filter((target) => baseCommandId(target.semanticCommandId) === "recordedMessages.load")
        .map((target) => String(target.nodeId)),
      [renderer.screen.getByRole("button", { name: "Load" }).nodeId],
      "the handler is owned by the rendered native button, not its React element",
    );
    for (const override of [
      { profileId: "wrong-profile" },
      { admissionSequence: "16" },
      { submissionId: "wrong-submission" },
    ]) {
      const request = await load();
      request.resolve(transport({ ...page("WRONG-OWNER-TEXT"), ...override }));
      await idle();
      assert.match(renderer.screen.captureText(), /Invalid saved message response/u);
      assert.doesNotMatch(renderer.screen.captureText(), /WRONG-OWNER-TEXT/u);
    }
    const valid = await load();
    valid.resolve(transport(page("VERIFIED-STORED-TEXT")));
    await idle();
    assert.match(renderer.screen.captureText(), /VERIFIED-STORED-TEXT/u);
    assert.match(renderer.screen.captureText(), /Saved profile: saved-profile/u);
    for (const field of ["expectedProfileId", "expectedAdmissionSequence"] as const) {
      const request = await load();
      context = {
        ...context,
        [field]: field === "expectedProfileId" ? "replacement-profile" : "16",
      };
      request.resolve(transport(page("LATE-TUPLE-TEXT")));
      await idle();
      assert.doesNotMatch(renderer.screen.captureText(), /LATE-TUPLE-TEXT|VERIFIED-STORED-TEXT/u);
      context = { ...context, expectedProfileId: "saved-profile", expectedAdmissionSequence: "17" };
      reader.refresh();
      await idle();
    }
    const before = requests.length;
    const deferred = reader.load();
    context = { ...context, expectedAdmissionSequence: "16" };
    await deferred;
    assert.equal(
      requests.length,
      before,
      "tuple replacement before deferred invocation prevents the text request",
    );
    context = { ...context, expectedAdmissionSequence: "17" };
    reader.refresh();
    await idle();
    const unavailable = await load();
    unavailable.resolve(
      transport({
        ...page(""),
        status: "unavailable",
        submissionId: null,
        profileId: null,
        admissionSequence: null,
        messages: [],
        cursor: null,
        nextCursor: null,
      }),
    );
    await idle();
    assert.match(renderer.screen.captureText(), /unavailable/u);
    assert.equal(
      requests.length,
      before + 1,
      "unavailable selected text never falls back to latest",
    );
  } finally {
    renderer.dispose();
    reader.dispose();
  }
});

void test("user reads every saved message part without replay or draft changes", async () => {
  const context = initial();
  const draft = { text: "keep my draft", submissionId: "active-submission" };
  const requests: { submissionId?: string; cursor?: string }[] = [];
  const first = {
    ...page(""),
    nextCursor: "second-cut",
    messages: [
      {
        sequence: "18",
        kind: "user-message" as const,
        offset: 0,
        text: "question\n" + "界🙂 ".repeat(120) + " USER-TAIL",
        final: true,
      },
      {
        sequence: "19",
        kind: "assistant-message" as const,
        offset: 0,
        text:
          Array.from({ length: 48 }, (_, index) => `saved line ${index}`).join("\n") +
          "\nFIRST-TAIL",
        final: false,
      },
    ],
  };
  const firstTail = first.messages[1];
  assert.ok(firstTail);
  const second = {
    ...page("SECOND-TAIL", "second-cut"),
    messages: [
      {
        sequence: "19",
        kind: "assistant-message" as const,
        offset: new TextEncoder().encode(firstTail.text).length,
        text: "SECOND-TAIL",
        final: true,
      },
    ],
  };
  let effects = 0;
  const peer = {
    async pageRecordedMessages(
      _identity: typeof identity,
      selection?: { submissionId: string; cursor?: string },
    ) {
      assert.deepEqual(_identity, identity);
      requests.push(selection ?? {});
      return transport(selection?.cursor === "second-cut" ? second : first);
    },
    async submitMessage() {
      effects++;
    },
    async resumeSession() {
      effects++;
    },
  };
  const reader = createRecordedMessagesViewer(
    () => context,
    peer,
    () => {},
  );
  // Native ancestors can leave less space than a presentation's estimated viewport.
  const source: EmbeddableView = {
    Component: () => {
      const { viewport } = useRenderContext();
      return createElement(reader.source.Component, {
        viewport: { ...viewport, rows: viewport.rows + 6 },
      });
    },
  };
  const renderer = renderView(source, { viewport: { columns: 60, rows: 18 } });
  async function idle() {
    await renderer.user.idle();
    await reader.source.whenIdle();
  }
  async function click(name: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true, `Pointer input must activate ${name}`);
    await idle();
  }
  function assertVisibleTailRange() {
    const painted = renderer.screen.captureText();
    const range = /Lines (\d+)–(\d+) \/ (\d+)/u.exec(painted);
    assert.ok(range);
    assert.equal(Number(range[2]), Number(range[3]));
    const visible = painted.split("\n").filter((text) => /saved line \d+|FIRST-TAIL/u.test(text));
    assert.equal(Number(range[2]) - Number(range[1]) + 1, visible.length);
    assert.equal(renderer.screen.getByRole("button", { name: "Down" }).node?.state.disabled, true);
    const region = renderer.screen.getByRole("region", { name: "Saved message text lines" });
    const placement = renderer.native.applied.geometry?.placements.find(
      (entry) => entry.node === region.nodeId,
    );
    assert.ok(placement?.clippedRect);
    assert.ok(placement.clippedRect.height < placement.contentRect.height);
  }
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(requests.length, 0);
    await click("Load");
    assert.deepEqual(requests, [{}]);
    let seen = renderer.screen.captureText();
    for (let step = 0; step < 30 && !seen.includes("FIRST-TAIL"); step++) {
      await click("Down");
      seen += "\n" + renderer.screen.captureText();
    }
    assert.match(seen, /USER-TAIL/u);
    assert.match(seen, /FIRST-TAIL/u);
    for (let index = 0; index < 48; index++)
      assert.match(seen, new RegExp(`\\bsaved line ${index}\\b`, "u"));
    assertVisibleTailRange();
    assert.match(seen, /user-message/u);
    assert.match(seen, /assistant-message/u);
    assert.match(seen, /saved-profile/u);
    assert.match(seen, /final=false/u);
    assert.deepEqual(requests, [{}], "reading lines must not query another page");
    await click("Next");
    assert.deepEqual(requests[1], { submissionId: "saved-submission", cursor: "second-cut" });
    assert.match(renderer.screen.captureText(), /SECOND-TAIL/u);
    await click("Back");
    assert.deepEqual(requests[2], { submissionId: "saved-submission", cursor: "first-cut" });
    assert.ok((await renderer.user.resize({ columns: 60, rows: 15 })).ok);
    await idle();
    let resizedSeen = renderer.screen.captureText();
    for (let step = 0; step < 30 && !resizedSeen.includes("FIRST-TAIL"); step++) {
      await click("Down");
      resizedSeen += "\n" + renderer.screen.captureText();
    }
    assert.match(resizedSeen, /FIRST-TAIL/u);
    for (let index = 0; index < 48; index++)
      assert.match(resizedSeen, new RegExp(`\\bsaved line ${index}\\b`, "u"));
    assertVisibleTailRange();
    assert.equal(requests.length, 3, "resize and line navigation keep the same saved page");
    // Leave room for the keyboard-controlled page movement below.
    for (let step = 0; step < 4; step++) await click("Up");
    await click("Down");
    const up = renderer.screen.getByRole("button", { name: "Down" });
    await renderer.user.clickTarget(up);
    await idle();
    const keyboard = await renderer.user.keyboard({ key: "Enter" });
    assert.ok(keyboard.ok);
    assert.equal(baseCommandId(keyboard.value.command?.commandId), "recordedMessages.down");
    await idle();
    const region = renderer.screen.getByRole("region", { name: "Saved message text lines" });
    assert.ok(region.node?.bounds);
    const wheel = await renderer.user.pointer({
      column: region.node.bounds.column,
      row: region.node.bounds.row,
      action: "wheel",
      delta: -1,
    });
    assert.ok(wheel.ok);
    assert.equal(baseCommandId(wheel.value.command?.commandId), "recordedMessages.scroll");
    await idle();
    assert.deepEqual(draft, { text: "keep my draft", submissionId: "active-submission" });
    assert.equal(effects, 0);
  } finally {
    renderer.dispose();
    reader.dispose();
  }
});

void test("saved message reader fences stale owners and keeps pending controls reachable", async () => {
  let context = initial();
  const requests: {
    resolve: (value: RecordedMessagePage) => void;
    reject: (cause: Error) => void;
  }[] = [];
  function requestAt(index = requests.length - 1) {
    const request = requests[index];
    assert.ok(request, "an explicit read must have reached the transport");
    return request;
  }
  let closes = 0;
  let stopped = "";
  const activeTask = "exact-active-task";
  const peer = {
    pageRecordedMessages() {
      return new Promise<RecordedMessagePage>((resolve, reject) =>
        requests.push({ resolve, reject }),
      );
    },
  };
  const reader = createRecordedMessagesViewer(
    () => context,
    peer,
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
            stopped = activeTask;
          },
        }),
      ),
  );
  let staleLoad: UIActionContext | undefined;
  let staleScene: ComponentTestRenderer["scene"] | undefined;
  let staleHandler: UIActionHandler | undefined;
  const { renderer, registry } = renderViewSpied(
    reader.source,
    { viewport: { columns: 80, rows: 24 } },
    (commandId, handler) => {
      if (baseCommandId(commandId) !== "recordedMessages.load") return handler;
      return (action) => {
        staleLoad = action;
        staleScene = renderer.scene;
        staleHandler = handler;
        return handler(action);
      };
    },
  );
  async function idle() {
    await renderer.user.idle();
    await reader.source.whenIdle();
  }
  async function click(name: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    await idle();
  }
  try {
    await click("Load");
    assert.equal(requests.length, 1);
    const firstPending = requestAt();
    await click("Back");
    assert.equal(requests.length, 1, "Back cancels locally without another read");
    firstPending.resolve(transport(page("CANCELLED-FIRST-SECRET")));
    await idle();
    assert.doesNotMatch(renderer.screen.captureText(), /CANCELLED-FIRST-SECRET/u);
    assert.match(renderer.screen.captureText(), /Read cancelled/u);
    await click("Load");
    const closingRequest = requestAt();
    await click("Stop current task");
    assert.equal(stopped, activeTask);
    await click("Close");
    assert.equal(closes, 1);
    closingRequest.resolve(transport(page("CLOSED-SECRET")));
    await idle();
    assert.doesNotMatch(renderer.screen.captureText(), /CLOSED-SECRET/u);
    reader.reopen();
    await idle();
    const load = staleLoad;
    if (load === undefined) assert.fail("stale load context was not captured");
    const beforeStaleAction = requests.length;
    assert.ok(staleScene && staleHandler);
    await dispatchStale(() => staleHandler?.(load));
    const late = await registry.dispatch(staleScene, load.nodeId, {
      kind: "keyboard",
      key: "Enter",
    });
    assert.equal(late.ok, false, "a late dispatch for the previous Load is refused");
    await idle();
    assert.equal(requests.length, beforeStaleAction);
    await click("Load");
    requestAt().resolve(transport(page("KEPT-PAGE", "first-cut", "second-cut")));
    await idle();
    await click("Next");
    const cancelled = requestAt();
    await click("Back");
    cancelled.resolve(transport(page("CANCELLED-TAIL", "second-cut")));
    await idle();
    assert.match(renderer.screen.captureText(), /KEPT-PAGE/u);
    assert.doesNotMatch(renderer.screen.captureText(), /CANCELLED-TAIL/u);
    await renderer.user.resize({ columns: 60, rows: 18 });
    await idle();
    for (const boundary of [
      "profile",
      "session",
      "generation",
      "connection",
      "disconnect",
      "open",
    ] as const) {
      context = initial();
      reader.refresh();
      await idle();
      await click("Load");
      const request = requestAt();
      context =
        boundary === "profile"
          ? { ...context, profileId: "other-profile" }
          : boundary === "session"
            ? { ...context, identity: { ...identity, sessionId: "other-session" } }
            : boundary === "generation"
              ? { ...context, generation: 2 }
              : boundary === "connection"
                ? { ...context, connectionId: "other-connection" }
                : boundary === "disconnect"
                  ? { ...context, connected: false }
                  : { ...context, open: false };
      reader.refresh();
      request.resolve(transport(page("STALE-SECRET")));
      await idle();
      assert.doesNotMatch(renderer.screen.captureText(), /STALE-SECRET/u);
    }
    // Newly rendered local escape controls remain usable after disconnect or host closure.
    for (const disconnected of [
      { connected: false, open: true },
      { connected: true, open: false },
    ]) {
      context = { ...initial(), ...disconnected };
      reader.refresh();
      await idle();
      const beforeClose: number = closes;
      const beforeRead: number = requests.length;
      await click("Close");
      assert.equal(closes, beforeClose + 1);
      assert.equal(requests.length, beforeRead);
      reader.reopen();
      await idle();
    }
    context = initial();
    reader.refresh();
    await idle();
    await click("Load");
    requestAt().resolve(
      transport({
        ...page(""),
        status: "unavailable",
        submissionId: null,
        profileId: null,
        admissionSequence: null,
        messages: [],
        cursor: null,
        nextCursor: null,
      }),
    );
    await idle();
    assert.match(renderer.screen.captureText(), /unavailable/u);
    await click("Load");
    requestAt().resolve(transport({ ...page(""), messages: [] }));
    await idle();
    assert.match(renderer.screen.captureText(), /No saved user or assistant text/u);
    await click("Load");
    requestAt().resolve({
      ...page("WRONG-OWNER"),
      identity: { ...identity, sessionId: "other-session" },
    });
    await idle();
    assert.match(renderer.screen.captureText(), /Invalid saved message response/u);
    assert.doesNotMatch(renderer.screen.captureText(), /WRONG-OWNER/u);
    await click("Load");
    requestAt().reject(new Error("private transport details"));
    await idle();
    assert.match(renderer.screen.captureText(), /could not be read/u);
    assert.doesNotMatch(renderer.screen.captureText(), /private transport details/u);
    // Revocation before the deferred method invocation must prevent the read itself.
    const before = requests.length;
    const deferred = reader.load();
    context = { ...context, profileId: "revoked-profile" };
    await deferred;
    assert.equal(requests.length, before);
    reader.refresh();
    await idle();
    await click("Load");
    reader.dispose();
    requestAt().resolve(transport(page("DISPOSED-SECRET")));
    await idle();
    assert.doesNotMatch(renderer.screen.captureText(), /DISPOSED-SECRET/u);
  } finally {
    renderer.dispose();
    reader.dispose();
  }
  const legacy = createRecordedMessagesViewer(initial, {}, () => {});
  const legacyRenderer = renderView(legacy.source, {
    viewport: { columns: 60, rows: 18 },
  });
  try {
    const load = await legacyRenderer.user.clickTarget(
      legacyRenderer.screen.getByRole("button", { name: "Load" }),
    );
    assert.ok(load.ok);
    assert.equal(load.value.pointer?.activated, true);
    await legacyRenderer.user.idle();
    await legacy.source.whenIdle();
    assert.match(legacyRenderer.screen.captureText(), /unsupported by this connection/u);
    const close = await legacyRenderer.user.clickTarget(
      legacyRenderer.screen.getByRole("button", { name: "Close" }),
    );
    assert.ok(close.ok);
    assert.equal(close.value.pointer?.activated, true);
  } finally {
    legacyRenderer.dispose();
    legacy.dispose();
  }
});
