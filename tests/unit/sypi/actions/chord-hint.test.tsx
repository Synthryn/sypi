import type * as Sytui from "@synthryn/sytui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountShell } from "../shell/testing.tsx";
import { ChordHint, noteKey } from "../../../../apps/sypi/src/actions/chord-hint.tsx";
import { buildKeymap } from "../../../../apps/sypi/src/actions/keymap.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { mountKit } from "../ui/testing.tsx";

// The test renderer has no keymap to wait on, so the app is given a sequence that does.
const waitingApp = vi.hoisted(() => ({ waiting: false }));
vi.mock("@synthryn/sytui", async (original) => {
  const real = await original<typeof Sytui>();
  const reporting = new WeakMap<object, object>();
  return {
    ...real,
    useApp: () => {
      const app = real.useApp();
      let shown = reporting.get(app);
      if (shown === undefined)
        reporting.set(app, (shown = { ...app, chordPending: () => waitingApp.waiting }));
      return shown;
    },
  };
});

describe("key sequences", () => {
  let mounted: Awaited<ReturnType<typeof mountKit>> | undefined;
  afterEach(() => mounted?.view.unmount());

  it("wait as long as keys.chordTimeoutMs says, 0 for the next key", () => {
    expect(buildKeymap(testConfig()).timeoutMs).toBe(1000);
    expect(buildKeymap(testConfig({ keys: { chordTimeoutMs: 0 } })).timeoutMs).toBe(0);
  });

  it("shows the keys pressed while one waits, and drops them when it stops", async () => {
    let waiting = true;
    const pending = () => waiting;
    mounted = await mountKit(<ChordHint pending={pending} />);
    noteKey({ key: "x", modifiers: ["ctrl"] });
    await mounted.view.findByText(/Ctrl\+X … waiting/u);
    waiting = false;
    await vi.waitFor(() => expect(mounted?.view.queryByText(/waiting/u)).toBeNull());
  });

  it.each(["full", "minimal", "zen"])(
    "is drawn over the %s shell, keys spelt as elsewhere",
    async (mode) => {
      waitingApp.waiting = true;
      const app = await mountShell([], { ui: { mode } });
      try {
        noteKey({ key: "x", modifiers: ["ctrl"] });
        noteKey({ key: "e", modifiers: ["ctrl"] });
        await app.view.findByText(/Ctrl\+X Ctrl\+E … waiting/u);
        expect(app.view.frame()).toContain("Ctrl+X Ctrl+E … waiting");
      } finally {
        waitingApp.waiting = false;
        await app.stop();
      }
    },
  );
});
