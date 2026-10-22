import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { createTranscriptNavigation } from "./navigation.tsx";
import { createElement, StrictMode } from "react";
import { createMinimalTranscriptNavigation } from "./minimal-navigation.tsx";
import { createEmbeddedReactSource } from "../presentation/react-compat.ts";

function createReactNavigation(initial: RuntimeClientSnapshot) {
  const navigation = createMinimalTranscriptNavigation(initial);
  const embedded = createEmbeddedReactSource(({ columns, rows }) =>
    createElement(StrictMode, null, createElement(navigation.Component, { columns, rows })),
  );
  const unsubscribe = navigation.subscribe(() => embedded.source.invalidate());
  return {
    ...navigation,
    source: embedded.source,
    get actions() {
      return navigation.actions;
    },
    dispose(): void {
      unsubscribe();
      embedded.dispose();
      navigation.dispose();
    },
  };
}

function snapshot(count: number): RuntimeClientSnapshot {
  return {
    connection: "connected",
    profile: { id: "profile-1", label: "Work" },
    projection: {
      version: { major: 1, minor: 0 },
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      cursor: "0",
      recent: [],
      submissions: [],
      completedStreams: [],
      waitingApprovals: [],
      runtime: "quiescent",
    },
    transcript: Array.from(
      { length: count },
      (_, index): RuntimeTranscriptEntry => ({
        id: `entry-${index}`,
        kind: "assistant",
        status: "running",
        content: `message-${index}`,
      }),
    ),
  };
}

for (const createNavigation of [createTranscriptNavigation, createReactNavigation]) {
  function render(initial: RuntimeClientSnapshot, columns = 80, rows = 24) {
    const navigation = createNavigation(initial);
    const actions = { ...navigation.actions };
    let renderer: ReturnType<typeof testRender>;
    try {
      renderer = testRender(navigation.source, { viewport: { columns, rows }, actions });
    } catch (cause) {
      navigation.dispose();
      throw cause;
    }
    assert.equal(renderer.native.acknowledgement.accepted, true);
    return {
      navigation,
      renderer,
      async update(next: RuntimeClientSnapshot) {
        navigation.updateSnapshot(next);
        Object.assign(actions, navigation.actions);
        await navigation.source.whenIdle();
        await renderer.user.idle();
      },
      async click(name: string) {
        const result = await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name }),
        );
        assert.ok(result.ok);
        assert.equal(result.value.route, "pointer");
        assert.equal(result.value.pointer?.activated, true);
        assert.ok(result.value.command?.commandId.startsWith("transcript."));
        await renderer.user.idle();
        await navigation.source.whenIdle();
      },
      text() {
        return renderer.screen.captureText();
      },
      dispose() {
        try {
          assert.equal(renderer.dispose().ok, true);
        } finally {
          navigation.dispose();
        }
      },
    };
  }

  void test(`${createNavigation.name}: transcript reader retains its anchor through streaming and explicitly returns live`, async () => {
    const initial = snapshot(10);
    const fixture = render(initial);
    try {
      assert.match(fixture.text(), /Live 8–10\/10/u);
      await fixture.click("Earlier entries");
      assert.match(fixture.text(), /Reading 7–9\/10/u);
      const keyboard = await fixture.renderer.user.keyboard({ key: "Enter" });
      assert.ok(keyboard.ok);
      assert.equal(keyboard.value.keyboard?.handled, true);
      assert.equal(keyboard.value.command?.commandId, "transcript.earlier.0");
      await fixture.renderer.user.idle();
      await fixture.navigation.source.whenIdle();
      assert.match(fixture.text(), /Reading 6–8\/10/u);
      const appended = snapshot(12);
      await fixture.update({
        ...appended,
        transcript: appended.transcript.map((entry) =>
          entry.id === "entry-5" ? { ...entry, content: "updated-anchor" } : entry,
        ),
      });
      assert.match(fixture.text(), /Reading 6–8\/12/u);
      assert.match(fixture.text(), /updated-anchor/u);
      assert.doesNotMatch(fixture.text(), /message-11/u);
      await fixture.click("Later entries");
      assert.match(fixture.text(), /Reading 7–9\/12/u);
      await fixture.click("Follow live tail");
      assert.match(fixture.text(), /Live 10–12\/12/u);
      assert.match(fixture.text(), /message-11/u);
    } finally {
      fixture.dispose();
    }
  });

  void test(`${createNavigation.name}: transcript scope replacement and reconnect fence stale actions with a live control`, async () => {
    let current = snapshot(10);
    const fixture = render(current);
    try {
      for (const field of [
        "profile",
        "runtimeId",
        "historyId",
        "sessionId",
        "connection",
      ] as const) {
        await fixture.click("Earlier entries");
        const stale = Object.values(fixture.navigation.actions);
        current =
          field === "profile"
            ? { ...current, profile: { id: "profile-2", label: "Personal" } }
            : field === "connection"
              ? { ...current, connection: "disconnected" }
              : {
                  ...current,
                  projection: {
                    ...current.projection,
                    identity: { ...current.projection.identity, [field]: `${field}-replacement` },
                  },
                };
        await fixture.update(current);
        const before = fixture.text();
        for (const action of stale) action();
        await fixture.navigation.source.whenIdle();
        await fixture.renderer.user.idle();
        assert.equal(fixture.text(), before, `${field} accepted a stale action`);
        if (field === "connection") {
          assert.match(before, /Reading/u);
          await fixture.click("Follow live tail");
        } else {
          assert.match(before, /Live/u);
          await fixture.click("Earlier entries");
          assert.match(fixture.text(), /Reading/u);
          await fixture.click("Follow live tail");
        }
        assert.match(fixture.text(), /Live/u);
      }
    } finally {
      fixture.dispose();
    }
  });

  void test(`${createNavigation.name}: transcript bounds long captured windows and keeps compact controls reachable`, async () => {
    const fixture = render(snapshot(50));
    try {
      assert.match(fixture.text(), /Live 48–50\/50/u);
      assert.doesNotMatch(fixture.text(), /message-46/u);
      const resize = await fixture.renderer.user.resize({ columns: 40, rows: 8 });
      assert.ok(resize.ok);
      await fixture.renderer.user.idle();
      await fixture.navigation.source.whenIdle();
      assert.match(fixture.text(), /Live 50–50\/50/u);
      assert.doesNotMatch(fixture.text(), /message-48/u);
      for (const name of ["Earlier entries", "Later entries", "Follow live tail"]) {
        const bounds = fixture.renderer.screen.getByRole("button", { name }).node?.bounds;
        assert.ok(bounds);
        assert.ok(bounds.width > 0 && bounds.height > 0 && bounds.column >= 0 && bounds.row >= 0);
        assert.ok(bounds.column + bounds.width <= 40 && bounds.row + bounds.height <= 8);
      }
      await fixture.click("Earlier entries");
      assert.match(fixture.text(), /Reading 49–49\/50/u);
      assert.match(fixture.text(), /message-48/u);
      await fixture.click("Follow live tail");
      assert.match(fixture.text(), /message-49/u);
    } finally {
      fixture.dispose();
    }
  });

  void test(`${createNavigation.name}: transcript missing anchor falls back honestly and empty or single captures stay usable`, async () => {
    const initial = snapshot(6);
    const fixture = render(initial);
    try {
      await fixture.click("Earlier entries");
      await fixture.update({
        ...initial,
        transcript: initial.transcript.filter((entry) => entry.id !== "entry-2"),
      });
      assert.match(fixture.text(), /Reading entry unavailable/u);
      assert.match(fixture.text(), /message-3/u);
      await fixture.click("Follow live tail");
      assert.doesNotMatch(fixture.text(), /Reading entry unavailable/u);
      await fixture.update(snapshot(0));
      assert.match(fixture.text(), /No captured entries/u);
      await fixture.update(snapshot(1));
      assert.match(fixture.text(), /Live 1–1\/1/u);
      assert.match(fixture.text(), /message-0/u);
    } finally {
      fixture.dispose();
    }
  });
}
