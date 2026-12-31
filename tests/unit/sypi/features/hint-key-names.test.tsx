import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { keyHints } from "../../../../apps/sypi/src/features/hint-keys.ts";
import { composerFeature } from "../../../../apps/sypi/src/features/composer/index.ts";
import { intent } from "../../../../apps/sypi/src/features/intent/index.tsx";
import type { Feature } from "../../../../apps/sypi/src/features/feature.ts";
import { runControlFeature } from "../../../../apps/sypi/src/features/run-control/index.ts";
import type { RunControl } from "../../../../apps/sypi/src/features/run-control/model.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { mountShell } from "../shell/testing.tsx";
import { mountReview, TWO_HUNKS } from "./changes-review/harness.tsx";
import { mount } from "./composer/harness.tsx";
import { mountReplay, SESSION } from "./session-replay/harness.tsx";
import { ALT, ALT_SHIFT, mountEditors, SEED } from "./settings/editors-harness.tsx";
import { mountFeature } from "./testing.tsx";

let end: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await end?.();
  end = undefined;
});

describe("keyHints", () => {
  const group = {
    keyUp: "shift+up",
    keyDown: "shift+down",
    keyPin: "",
    keyNext: "N",
    keyPrev: "n",
  };

  it("says shared modifiers once and leaves a bare character as it is typed", () => {
    expect(keyHints("{up}/{down} move  {next}/{prev} file", group)).toBe(
      "Shift+Up/Down move  N/n file",
    );
  });

  it("drops a hint without a key, and one of two keys that is empty", () => {
    expect(keyHints("{pin} pin  Esc close", group)).toBe("Esc close");
    expect(keyHints("{pin}/{up} move", group)).toBe("Shift+Up move");
  });

  it("leaves a name that is no key setting", () => {
    expect(keyHints("{count} marked  {newTheme}", group)).toBe("{count} marked  {newTheme}");
  });

  it("knows every key a page's hint line names", () => {
    const config = testConfig();
    const pages = [
      config.library,
      config.changesReview,
      config.instructions,
      config.originals,
      config.receipts,
      config.replay,
      config.stats,
    ];
    const lines = pages.flatMap((page) =>
      Object.entries(page).flatMap(([name, text]: [string, unknown]) =>
        name.startsWith("hints") && typeof text === "string"
          ? [keyHints(text, page).replace("{count}", "")]
          : [],
      ),
    );
    expect(lines.length).toBeGreaterThan(pages.length);
    expect(lines.filter((line) => line.includes("{"))).toEqual([]);
  });
});

it("no built-in wording spells a key in lower case", () => {
  const odd = SETTINGS.definitions.filter(
    ({ default: text }) =>
      typeof text === "string" &&
      text.includes(" ") &&
      /(?:^|[\s(])(?:(?:ctrl|alt|shift)[+-]\w|(?:esc|enter) to )/u.test(text),
  );
  expect(odd.map(({ id }) => id)).toEqual([]);
});

const accepted = () => Promise.resolve({ ok: true as const });

describe("a hint follows the key set for it", () => {
  it("in the change review", async () => {
    const m = await mountReview([["c1", { path: "src/app.ts", diff: TWO_HUNKS }]], {
      columns: 200,
      settings: { changesReview: { keyKeep: "ctrl+y", keyRevert: "" } },
    });
    end = m.unmount;
    await m.open();
    const hints = m.view
      .frame()
      .split("\n")
      .find((line) => line.includes("Esc close"));
    expect(hints).toContain("Ctrl+Y keep");
    expect(hints).not.toContain("revert");
  });

  it("in the replay, where a setting may hold several keys", async () => {
    const m = await mountReplay(SESSION, { settings: { replay: { keyStats: "f3,g" } } });
    end = () => m.view.unmount();
    await m.open();
    expect(m.view.frame()).toContain("F3 statistics");
    expect(m.view.frame()).toContain("Left/Right step");
  });

  it.each([
    ["the key that stops it", ["f8"], /Reading\s+F8 to stop/u],
    ["nothing when no key does", [], /Reading\s*$/u],
  ] as const)("beside a running turn: %s", async (_said, keys, seen) => {
    const m = await mountFeature(intent, ["intent"], {
      settings: { actions: { keymap: { "run.stop": { keys } } }, turns: { duration: false } },
      before: ({ actions }) => void actions.provide({ id: "run.stop", run: () => {} }),
    });
    end = () => m.view.unmount();
    m.client.switchSession("s1");
    m.emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "run.intent", sessionId: "s1", seq: 2, text: "Reading" },
    );
    await m.settle();
    expect(m.view.frame()).toMatch(seen);
  });

  it("in what the stop line asks and offers", async () => {
    const control: RuntimeControl = {
      send: accepted,
      stop: accepted,
      shell: accepted,
      approve: accepted,
    };
    let run: RunControl | undefined;
    const stopLine: Feature = {
      id: "stop",
      install: (context) => {
        const made = runControlFeature({ ...context, control });
        run = made.run;
        for (const id of ["run.stop", "session.send"] as const)
          context.actions.provide({ id, run: made.run.handlers[id] });
        // The working line is there too: it must not take the place of the question.
        context.slots.declare("intent", () => <span>working</span>);
        return made.feature.install(context);
      },
    };
    const m = await mountFeature(stopLine, ["stop"], {
      settings: {
        runtime: { confirmInterrupt: true },
        actions: { keymap: { "run.stop": { keys: ["f8"] }, "session.send": { keys: ["f7"] } } },
      },
    });
    end = () => m.view.unmount();
    m.client.switchSession("s1");
    m.emit(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "A" },
      { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
    );
    const stop = async (): Promise<void> => {
      await run?.handlers["run.stop"]();
      await m.settle();
    };
    await stop();
    expect(m.view.frame()).toContain("Press F8 again to stop");
    await stop();
    m.emit({ type: "run.finished", sessionId: "s1", seq: 3, runId: "r1", status: "cancelled" });
    await stop();
    expect(m.view.frame()).toContain("F7 to continue");
  });

  it("in the settings editors", async () => {
    const m = await mountEditors(
      { global: `${SEED}[editors]\nkeyMoveUp = "f6"\n[settingsUi]\nkeyReset = "f5"\n` },
      40,
      160,
    );
    await m.open();
    await m.keys(ALT("s"));
    expect(m.frame()).toContain("F6/Shift+Down reorder");
    await m.keys("{Escape}");
    await m.keys(ALT_SHIFT("k"));
    expect(m.frame()).toContain("F5 restores the default");
  });

  it("in the Minimal prompt while a turn runs", async () => {
    const m = await mountShell(
      [composerFeature],
      { ui: { mode: "minimal" }, actions: { keymap: { "run.stop": { keys: ["f8"] } } } },
      { columns: 100, rows: 30 },
    );
    end = () => m.stop();
    m.client.switchSession("a");
    m.client.push(
      { type: "session.opened", sessionId: "a", seq: 1, title: "A" },
      { type: "run.started", sessionId: "a", seq: 2, runId: "r1" },
    );
    m.client.flush();
    await m.settle();
    expect(m.view.frame()).toContain("F8 to interrupt");
  });

  it("in the notice that a second press quits", async () => {
    const m = await mount({ actions: { keymap: { "composer.interrupt": { keys: ["f9"] } } } });
    end = () => m.view.unmount();
    const toasts: (string | undefined)[] = [];
    m.context.actions.provide({ id: "toast.show", run: (text) => void toasts.push(text) });
    m.client.switchSession("a");
    m.client.push(
      { type: "session.opened", sessionId: "a", seq: 1, title: "A" },
      { type: "run.started", sessionId: "a", seq: 2, runId: "r1" },
    );
    m.client.flush();
    await m.actions.run("composer.interrupt");
    expect(toasts).toEqual(["Turn stopped. Press F9 again to quit"]);
  });
});
