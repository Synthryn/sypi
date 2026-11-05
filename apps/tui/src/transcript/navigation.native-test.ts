import assert from "node:assert/strict";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { createTranscriptNavigation } from "./navigation.tsx";
import { createElement, Fragment, StrictMode } from "react";
import { createMinimalTranscriptNavigation } from "./minimal-navigation.tsx";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction } from "../presentation/owned-actions.tsx";

function createReactNavigation(initial: RuntimeClientSnapshot) {
  const navigation = createMinimalTranscriptNavigation(initial);
  const embedded = createReactView({
    initialState: 0,
    render: (_state, { viewport: { columns, rows } }) =>
      createElement(StrictMode, null, createElement(navigation.Component, { columns, rows })),
  });
  const unsubscribe = navigation.subscribe(() => embedded.invalidate());
  return {
    ...navigation,
    source: embedded,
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

/** The reader's visible 1-based entry range, as announced to the user. */
function position(text: string, mode: "Live" | "Reading") {
  const match = new RegExp(`${mode} (\\d+)–(\\d+)/(\\d+)`, "u").exec(text);
  assert.ok(match, `missing ${mode} position:\n${text}`);
  return { first: Number(match[1]), last: Number(match[2]), total: Number(match[3]) };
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
    // Like the shell, the host owns the navigation's current commands for as long as it is mounted.
    const host = createReactView({
      initialState: 0,
      render: () =>
        createElement(
          Fragment,
          null,
          ...Object.entries(navigation.actions).map(([commandId, onAction]) =>
            createElement(OwnedAction, { key: commandId, commandId, onAction }),
          ),
          createElement(navigation.source.Component, {}),
        ),
    });
    const unsubscribe = navigation.source.subscribe(() => host.invalidate());
    let renderer: ReturnType<typeof testRender>;
    try {
      renderer = renderView(host, { viewport: { columns, rows } });
    } catch (cause) {
      unsubscribe();
      host.dispose();
      navigation.dispose();
      throw cause;
    }
    assert.equal(renderer.native.acknowledgement.accepted, true);
    return {
      navigation,
      renderer,
      async update(next: RuntimeClientSnapshot) {
        navigation.updateSnapshot(next);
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
          unsubscribe();
          host.dispose();
          navigation.dispose();
        }
      },
    };
  }

  void test(`${createNavigation.name}: transcript reader retains its anchor through streaming and explicitly returns live`, async () => {
    const initial = snapshot(10);
    const fixture = render(initial);
    try {
      const live = position(fixture.text(), "Live");
      assert.equal(live.last, 10);
      assert.ok(live.first > 1, "the live window stays bounded");
      const size = live.last - live.first;
      await fixture.click("Earlier entries");
      assert.deepEqual(position(fixture.text(), "Reading"), {
        first: live.first - 1,
        last: live.last - 1,
        total: 10,
      });
      const keyboard = await fixture.renderer.user.keyboard({ key: "Enter" });
      assert.ok(keyboard.ok);
      assert.equal(keyboard.value.keyboard?.handled, true);
      assert.equal(keyboard.value.command?.commandId, "transcript.earlier.0");
      await fixture.renderer.user.idle();
      await fixture.navigation.source.whenIdle();
      const anchored = live.first - 2;
      assert.deepEqual(position(fixture.text(), "Reading"), {
        first: anchored,
        last: anchored + size,
        total: 10,
      });
      const appended = snapshot(12);
      await fixture.update({
        ...appended,
        transcript: appended.transcript.map((entry) =>
          entry.id === "entry-5" ? { ...entry, content: "updated-anchor" } : entry,
        ),
      });
      assert.deepEqual(position(fixture.text(), "Reading"), {
        first: anchored,
        last: anchored + size,
        total: 12,
      });
      assert.match(fixture.text(), /updated-anchor/u);
      assert.doesNotMatch(fixture.text(), /message-11/u);
      await fixture.click("Later entries");
      assert.deepEqual(position(fixture.text(), "Reading"), {
        first: anchored + 1,
        last: anchored + 1 + size,
        total: 12,
      });
      await fixture.click("Follow live tail");
      assert.deepEqual(position(fixture.text(), "Live"), {
        first: 12 - size,
        last: 12,
        total: 12,
      });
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
        for (const action of stale) void action();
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
      const live = position(fixture.text(), "Live");
      assert.equal(live.last, 50);
      assert.ok(live.first > 1, "the live window stays bounded");
      assert.doesNotMatch(fixture.text(), new RegExp(`message-${String(live.first - 2)}\\b`, "u"));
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
    const initial = snapshot(24);
    const fixture = render(initial);
    try {
      await fixture.click("Earlier entries");
      const anchor = position(fixture.text(), "Reading").first - 1;
      await fixture.update({
        ...initial,
        transcript: initial.transcript.filter((entry) => entry.id !== `entry-${String(anchor)}`),
      });
      assert.match(fixture.text(), /Reading entry unavailable/u);
      assert.match(fixture.text(), new RegExp(`message-${String(anchor + 1)}\\b`, "u"));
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
