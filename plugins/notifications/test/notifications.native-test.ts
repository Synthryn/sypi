import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createRoot } from "@sytui/react";
import { testRender } from "@sytui/testing";
import {
  createTerminalNotification,
  type TerminalNotificationState,
} from "../ui/notifications.tsx";

function state(deliveryId = "notice-a"): TerminalNotificationState {
  return {
    notice: {
      deliveryId,
      source: {
        eventId: `event-${deliveryId}`,
        revision: "1",
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        origin: {
          kind: "run",
          execution: { profileId: "profile", runId: "run", generation: "1", configRevision: "1" },
          submissionId: "submission",
        },
        kind: "run.completed",
        relatedId: "submission",
        state: "completed",
      },
      policyRevision: "1",
      priority: "normal",
      title: "Run completed",
      body: "Open context to inspect",
    },
    status: {
      deliveryId,
      sourceEventId: `event-${deliveryId}`,
      channel: "terminal",
      status: "submitted",
      reason: "none",
    },
  };
}

/** The notification commands the root currently answers. */
function live(root: ReturnType<typeof createRoot>): string[] {
  return ["open", "dismiss"].flatMap((kind) =>
    Array.from({ length: 16 }, (_, generation) => `notification.${kind}.${generation}`).filter(
      (commandId) => root.actionRegistry.getHandler(commandId) !== undefined,
    ),
  );
}

function fixture(initial = state(), columns = 80, rows = 24) {
  const dismissed: string[] = [];
  const navigated: string[] = [];
  const component = createTerminalNotification({
    initial,
    onDismiss: (id) => dismissed.push(id),
    onNavigate: (id) => navigated.push(id),
  });
  const root = createRoot();
  root.render(createElement(component.Component, {}));
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(root, {
      viewport: { columns, rows },
      actionRegistry: root.actionRegistry,
    });
  } catch (cause) {
    root.unmount();
    component.dispose();
    throw cause;
  }
  assert.equal(renderer.native.acknowledgement.accepted, true);
  return {
    component,
    root,
    renderer,
    dismissed,
    navigated,
    async idle() {
      await renderer.user.idle();
    },
    async update(next: TerminalNotificationState) {
      component.update(next);
      await this.idle();
    },
    async click(name: string) {
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      assert.ok(result.ok);
      assert.equal(result.value.route, "pointer");
      assert.equal(result.value.pointer?.activated, true);
      await this.idle();
    },
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        root.unmount();
        component.dispose();
      }
    },
  };
}

void test("notification component bounds safe wide and narrow presentation", async () => {
  for (const columns of [80, 26]) {
    const initial = state();
    assert.ok(initial.notice);
    const f = fixture(
      { ...initial, notice: { ...initial.notice, body: "資料 👩🏽‍💻 ".repeat(15) } },
      columns,
      12,
    );
    try {
      await f.idle();
      const text = f.renderer.screen.captureText();
      assert.ok(text.includes("Run completed"));
      assert.ok(text.includes("Submitted"));
      assert.ok(text.includes("資料 👩🏽‍💻"), "runtime Unicode body prefix must be painted");
      let previousBottom = 0;
      for (const name of ["Open notification context", "Dismiss notification"]) {
        const bounds = f.renderer.screen.getByRole("button", { name }).node?.bounds;
        assert.ok(bounds);
        assert.ok(bounds.width > 0 && bounds.height > 0);
        assert.ok(bounds.column >= 0 && bounds.row >= 0);
        assert.ok(bounds.column + bounds.width <= columns && bounds.row + bounds.height <= 8);
        assert.ok(bounds.row >= previousBottom, "notification controls must not overlap");
        previousBottom = bounds.row + bounds.height;
      }
      assert.deepEqual(f.dismissed, []);
      assert.deepEqual(f.navigated, []);
      await f.click("Open notification context");
      assert.deepEqual(f.navigated, ["notice-a"]);
      await f.click("Dismiss notification");
      assert.deepEqual(f.dismissed, ["notice-a"]);
      assert.equal(f.renderer.screen.captureText().includes("Run completed"), false);
    } finally {
      f.dispose();
    }
  }
  const f = fixture(state(), 20, 6);
  try {
    await f.idle();
    assert.ok(f.renderer.screen.captureText().includes("Resize"));
    assert.deepEqual(f.dismissed, []);
  } finally {
    f.dispose();
  }
});

void test("notification mouse and keyboard actions target only the exact delivery", async () => {
  const f = fixture();
  try {
    await f.idle();
    await f.click("Open notification context");
    assert.deepEqual(f.navigated, ["notice-a"]);
    const stale = live(f.root);
    assert.equal(stale.length, 2);
    await f.update(state("notice-b"));
    for (const commandId of stale)
      assert.equal(f.root.actionRegistry.getHandler(commandId), undefined);
    assert.deepEqual(f.dismissed, []);
    assert.deepEqual(f.navigated, ["notice-a"]);
    await f.click("Dismiss notification");
    assert.deepEqual(f.dismissed, ["notice-b"]);
    assert.equal(f.renderer.screen.captureText().includes("Run completed"), false);
  } finally {
    f.dispose();
  }

  const keyboard = fixture(state("keyboard"));
  try {
    await keyboard.idle();
    const open = keyboard.renderer.screen.getByRole("button", {
      name: "Open notification context",
    });
    const dismiss = keyboard.renderer.screen.getByRole("button", { name: "Dismiss notification" });
    assert.equal(keyboard.renderer.screen.queryFocused(), open.nodeId);
    const openEnter = await keyboard.renderer.user.keyboard({ key: "Enter" });
    assert.ok(openEnter.ok);
    assert.equal(openEnter.value.handled, true);
    assert.equal(String(openEnter.value.targetId), open.nodeId);
    await keyboard.idle();
    assert.deepEqual(keyboard.navigated, ["keyboard"]);
    assert.deepEqual(keyboard.dismissed, []);
    const tab = await keyboard.renderer.user.keyboard({ key: "Tab" });
    assert.ok(tab.ok);
    assert.equal(tab.value.handled, true);
    assert.equal(String(tab.value.targetId), dismiss.nodeId);
    assert.equal(keyboard.renderer.screen.queryFocused(), dismiss.nodeId);
    const dismissEnter = await keyboard.renderer.user.keyboard({ key: "Enter" });
    assert.ok(dismissEnter.ok);
    assert.equal(dismissEnter.value.handled, true);
    assert.equal(String(dismissEnter.value.targetId), dismiss.nodeId);
    await keyboard.idle();
    assert.deepEqual(keyboard.dismissed, ["keyboard"]);
    assert.deepEqual(keyboard.navigated, ["keyboard"]);
    assert.equal(keyboard.renderer.screen.captureText().includes("Run completed"), false);
  } finally {
    keyboard.dispose();
  }
});

void test("notification status repair stays truthful and disposal fences local callbacks", async () => {
  const initial = state();
  assert.ok(initial.status);
  const f = fixture(initial);
  try {
    await f.idle();
    assert.ok(f.renderer.screen.captureText().includes("Submitted"));
    assert.equal(/\b(?:delivered|read)\b/iu.test(f.renderer.screen.captureText()), false);
    for (const [status, reason, label] of [
      ["unknown", "transport", "Unknown; may be submitted"],
      ["failed", "unavailable", "Failed; not submitted"],
      ["cancelled", "cancelled", "Cancelled before submission"],
    ] as const) {
      await f.update({ ...initial, status: { ...initial.status, status, reason } });
      assert.ok(f.renderer.screen.captureText().includes(label));
      assert.equal(f.renderer.screen.captureText().includes("Submitted"), false);
    }
    assert.deepEqual(f.navigated, []);
    assert.deepEqual(f.dismissed, []);
    const stale = live(f.root);
    assert.equal(stale.length, 2);
    f.component.dispose();
    await f.idle();
    for (const commandId of stale)
      assert.equal(f.root.actionRegistry.getHandler(commandId), undefined);
    assert.deepEqual(f.navigated, []);
    assert.deepEqual(f.dismissed, []);
  } finally {
    f.dispose();
  }
});

void test("notification rejects control text and mismatched status beside a permitted notice", () => {
  const initial = state();
  assert.ok(initial.notice && initial.status);
  const { notice, status } = initial;
  const options = { onDismiss: () => {}, onNavigate: () => {} };
  assert.throws(
    () =>
      createTerminalNotification({
        ...options,
        initial: { ...initial, notice: { ...notice, body: "\u001b]52;c;hidden\u0007" } },
      }),
    SyntaxError,
  );
  assert.throws(
    () =>
      createTerminalNotification({
        ...options,
        initial: { ...initial, status: { ...status, deliveryId: "another" } },
      }),
    SyntaxError,
  );
  const permitted = createTerminalNotification({ ...options, initial });
  permitted.dispose();
});
