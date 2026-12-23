import { describe, expect, it } from "vitest";
import { shippedCatalog } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { actionLabel } from "../../../../../apps/sypi/src/features/tour/model.ts";
import { folder, mount, PROBE, script } from "./harness.tsx";
import {
  createPaneHost,
  type PaneOwner,
} from "../../../../../apps/sypi/src/features/panes/model.ts";
import { eventually } from "../../../../helpers/eventually.ts";

let seq = 0;
/** A session with one user and one assistant message, as the runtime would stream them. */
function conversation(sessionId: string, title: string, answer: string): UiEvent[] {
  const events: UiEvent[] = [{ type: "session.opened", sessionId, seq: ++seq, title }];
  for (const [at, role] of (["user", "assistant"] as const).entries()) {
    const messageId = `${sessionId}-m${at}`;
    events.push(
      { type: "message.started", sessionId, seq: ++seq, messageId, role },
      {
        type: "block.delta",
        sessionId,
        seq: ++seq,
        messageId,
        blockId: `${messageId}:text`,
        kind: "text",
        text: at === 0 ? "question" : answer,
      },
    );
  }
  return events;
}

const rebound = (keymap: Record<string, { keys: string[] }>): SypiConfig => ({
  ...testConfig(),
  actions: { keymap, commands: {} },
});

function host(listed = false) {
  const dir = folder();
  const bin = script(dir, "fakegit", PROBE);
  const config = createStore<SypiConfig>(
    testConfig({
      panes: { lazygitCommand: bin, programs: listed ? `lazygit=${bin}` : "" },
      multiplexers: { panes: "off" },
    }),
  );
  const app = createAppStore({
    themeId: config.get().theme.id,
    runtime: { profile: "Default", workspace: dir },
  });
  return createPaneHost({ app, config, actions: createActionRegistry() });
}

const ids = (panes: ReturnType<typeof host>) => panes.store.get().panes.map((pane) => pane.id);

describe("split view and the panes package", () => {
  it("leaves with the package, closed, and comes back as one split", async () => {
    const t = await mount({ layout: { leftSidebarMinColumns: 400, rightSidebarMinColumns: 400 } });
    try {
      t.client.push(...conversation("main", "Main work", "main answer"));
      t.client.push(...conversation("other", "Other work", "other answer"));
      t.client.flush();
      t.client.switchSession("main");
      await t.actions.run("split.pick", "other");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("Other work"));

      t.panes.setEnabled(false);
      await t.settle();
      expect(t.view.frame()).not.toContain("Other work");

      t.panes.setEnabled(true);
      await t.panes.ready();
      await t.settle();
      // Nothing of the old split stays open on its own.
      expect(t.view.frame()).not.toContain("Other work");
      await t.actions.run("split.pick", "other");
      await t.settle();
      const shown = t.view.frame().split("Other work").length - 1;
      expect(shown).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("package chords", () => {
  it("show and apply the chord the person set, not the default", () => {
    const config = rebound({
      "pane.escape": { keys: ["ctrl+q"] },
      "split.toggle": { keys: ["alt+shift+s"] },
    });
    const keys = (id: string) => shippedCatalog(config).actions.find((a) => a.id === id)?.keys;
    expect(keys("pane.escape")).toEqual(["ctrl+q"]);
    expect(keys("split.toggle")).toEqual(["alt+shift+s"]);
    expect(actionLabel(config, createActionRegistry(), "split.toggle", true)).toBe("alt+shift+s");
  });
});

const OFFICIAL: PaneOwner = { id: "panes", builtin: true };

describe("pane ownership", () => {
  it("ends only the turned-off package's terminals, even when another declares the same kind", async () => {
    const panes = host(true);
    await panes.open("lazygit", undefined, undefined, OFFICIAL);
    await panes.open("lazygit", undefined, undefined, { id: "other", builtin: false });
    expect(ids(panes)).toEqual(["lazygit", "other/lazygit"]);
    panes.closeOwner("other");
    expect(ids(panes)).toEqual(["lazygit"]);
    panes.closeOwner("panes");
    expect(ids(panes)).toEqual([]);
  });

  it("gives the built-in lazygit program to the official package only", async () => {
    const panes = host();
    const refused = await panes.open("lazygit", undefined, undefined, {
      id: "other",
      builtin: false,
    });
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining("panes.programs") });
    expect(ids(panes)).toEqual([]);
    expect(await panes.open("lazygit", undefined, undefined, OFFICIAL)).toEqual({ ok: true });
  });
});
