import { afterEach, describe, expect, it } from "vitest";
import type { QuitChoice, QuitSource } from "../../../../../apps/sypi/src/runtime/quit.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { quitFeature } from "../../../../../apps/sypi/src/features/quit/index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;

interface Options {
  readonly active?: boolean;
  readonly choice?: QuitChoice;
  /** Holds `quit` until released, to observe the waiting state. */
  readonly hold?: boolean | "forever";
  readonly refuse?: string;
  /** The runtime never answers `state` (a wedged runtime), or answers it with this failure. */
  readonly state?: "silent" | Error;
  /** A pending approval's unattended window in minutes; absent: none pending. */
  readonly approvalWaitMinutes?: number;
}

async function mount(options: Options = {}) {
  const log: string[] = [];
  let choice = options.choice ?? null;
  let release!: () => void;
  const gate = options.hold === true ? new Promise<void>((done) => (release = done)) : undefined;
  const source: QuitSource = {
    state: () =>
      options.state === "silent"
        ? new Promise(() => undefined)
        : options.state instanceof Error
          ? Promise.reject(options.state)
          : Promise.resolve({
              active: options.active ?? true,
              choice,
              approvalWaitMinutes: options.approvalWaitMinutes ?? null,
            }),
    remember(next) {
      log.push(`remember ${String(next)}`);
      choice = next;
      return Promise.resolve();
    },
    async quit(behavior) {
      log.push(`quit ${behavior}`);
      if (options.refuse !== undefined) throw new Error(options.refuse);
      await (options.hold === "forever" ? new Promise(() => undefined) : gate);
    },
  };
  const exits: string[] = [];
  const { feature, control } = quitFeature({ source, exit: () => exits.push("exit") });
  const m = await mountFeature(feature, ["palette"], {
    settings: { progress: { reduceMotion: true } },
  });
  mounted = m;
  const run = async (id: string) => {
    await m.actions.run(id);
    await m.settle();
  };
  const press = async (name: string | RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  /** The screen cells under the focused control's box: its label, for a button. */
  const focusedText = (): string => {
    const box = m.focused();
    if (box === null) return "";
    return m.view
      .frame()
      .split("\n")
      .slice(box.row, box.row + box.height)
      .map((line) => line.slice(box.column, box.column + box.width))
      .join("\n");
  };
  /** Tabs to the control labelled `label` and presses Enter; throws rather than press whatever else holds focus. */
  const activate = async (label: string) => {
    for (let tabs = 0; !focusedText().includes(label); tabs++) {
      if (tabs === 8) throw new Error(`Tab never reached "${label}"`);
      await m.view.user.keyboard("{Tab}");
      await m.settle();
    }
    await m.view.user.keyboard("{Enter}");
    await m.settle();
  };
  return { ...m, log, exits, control, run, press, focusedText, activate, release: () => release() };
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const BUTTONS = ["Keep running in background", "Stop and quit", "Remember my choice", "Cancel"];

describe("quitting", () => {
  it("leaves at once, without asking the runtime to do anything, when nothing runs", async () => {
    const t = await mount({ active: false });
    await t.run("app.quit");
    expect(t.exits).toEqual(["exit"]);
    expect(t.log).toEqual([]);
    expect(t.view.frame()).not.toContain("Quit with work running?");
  });

  it("asks what happens to running work and does not leave until answered", async () => {
    const t = await mount();
    await t.run("app.quit");
    const frame = t.view.frame();
    for (const label of ["Quit with work running?", ...BUTTONS]) expect(frame).toContain(label);
    expect(t.exits).toEqual([]);
    await t.run("app.quit");
    expect(t.view.frame()).toContain("Quit with work running?");
    expect(t.exits).toEqual([]);
    expect(t.log).toEqual([]);
  });

  it("puts the one primary action last in the footer, after the quiet and secondary ones", async () => {
    const t = await mount();
    await t.run("app.quit");
    const row =
      t.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Cancel")) ?? "";
    expect(row.indexOf("Cancel")).toBeLessThan(row.indexOf("Stop and quit"));
    expect(row.indexOf("Stop and quit")).toBeLessThan(row.indexOf("Keep running in background"));
  });

  it("opens with the primary action focused, so Enter keeps the work running", async () => {
    const t = await mount();
    await t.run("app.quit");
    expect(t.focusedText()).toContain("Keep running in background");
  });

  const ANSWERS = [
    ["Keep running in background", "quit continue"],
    ["Stop and quit", "quit stop"],
  ] as const;
  for (const [name, call] of ANSWERS) {
    it(`${name} tells the runtime and leaves, by pointer`, async () => {
      const t = await mount();
      await t.run("app.quit");
      await t.press(name);
      expect(t.log).toEqual([call]);
      expect(t.exits).toEqual(["exit"]);
    });
    it(`${name} tells the runtime and leaves, by keyboard`, async () => {
      const t = await mount();
      await t.run("app.quit");
      await t.activate(name);
      expect(t.log).toEqual([call]);
      expect(t.exits).toEqual(["exit"]);
    });
  }

  it("says how long a pending approval waits in the background, in the user's words", async () => {
    const t = await mount({ approvalWaitMinutes: 45 });
    await t.run("app.quit");
    expect(t.view.frame()).toContain("it waits 45 min in the background");
    t.config.set(configWith({ quit: { approvalWait: "Approval holds {minutes} min." } }));
    await t.settle();
    expect(t.view.frame()).toContain("Approval holds 45 min.");
  });

  it("says a pending approval waits for ever when the window is 0, and says nothing with none pending", async () => {
    const forever = await mount({ approvalWaitMinutes: 0 });
    await forever.run("app.quit");
    expect(forever.view.frame()).toContain("it waits in the");
    await mounted?.view.unmount();
    const none = await mount();
    await none.run("app.quit");
    expect(none.view.frame()).not.toContain("approval");
  });

  it("is as wide in columns as the setting says, and never wider than the window", async () => {
    const t = await mount();
    await t.run("app.quit");
    // The title row spans the sheet less its padding: two columns at each side, and the close icon button (glyph plus its own padding).
    const width = () => {
      const row =
        t.view
          .frame()
          .split("\n")
          .find((line) => line.includes("Quit with work running?")) ?? "";
      return row.lastIndexOf("\u2715") - row.indexOf("Quit with work running?") + 1 + 6;
    };
    // The ask is drawn at the smallest standard modal that holds it, so never narrower than asked.
    const asked = width();
    expect(asked).toBeGreaterThanOrEqual(64);
    t.config.set(configWith({ quit: { dialogWidth: 40 } }));
    await t.settle();
    expect(width()).toBeGreaterThanOrEqual(40);
    expect(width()).toBeLessThan(asked);
    t.config.set(configWith({ quit: { dialogWidth: 200 } }));
    await t.settle();
    expect(width()).toBeLessThan(100); // the window is 100 columns wide
  });

  it("Cancel keeps the UI and the work, by pointer", async () => {
    const t = await mount();
    await t.run("app.quit");
    await t.press("Cancel");
    expect(t.view.frame()).not.toContain("Quit with work running?");
    expect([t.log, t.exits]).toEqual([[], []]);
  });

  it("Cancel keeps the UI and the work, by keyboard", async () => {
    const t = await mount();
    await t.run("app.quit");
    await t.activate("Cancel");
    expect(t.view.frame()).not.toContain("Quit with work running?");
    expect([t.log, t.exits]).toEqual([[], []]);
  });

  it("Escape closes the dialog without touching the work", async () => {
    const t = await mount();
    await t.run("app.quit");
    await t.view.user.keyboard("{Escape}");
    await t.settle();
    expect(t.view.frame()).not.toContain("Quit with work running?");
    expect(t.log).toEqual([]);
    expect(t.exits).toEqual([]);
  });

  it("remembers the choice when ticked, and the next quit skips the dialog", async () => {
    const t = await mount();
    await t.run("app.quit");
    expect(t.view.frame()).toContain("\u25A1 Remember my choice");
    await t.press(/Remember my choice/u);
    expect(t.view.frame()).toContain("\u25A0 Remember my choice");
    await t.press("Keep running in background");
    expect(t.log).toEqual(["remember continue", "quit continue"]);
    expect(t.exits).toEqual(["exit"]);

    // The next launch of the UI: the dialog of the closed one is gone.
    t.control.cancel();
    await t.run("app.quit");
    expect(t.view.frame()).not.toContain("Quit with work running?");
    expect(t.log.slice(2)).toEqual(["quit continue"]);
    expect(t.exits).toHaveLength(2);
  });

  it("applies a remembered stop without asking", async () => {
    const t = await mount({ choice: "stop" });
    await t.run("app.quit");
    expect(t.log).toEqual(["quit stop"]);
    expect(t.exits).toEqual(["exit"]);
  });

  it("shows that it waits for the runtime, refuses a second answer, then leaves", async () => {
    const t = await mount({ hold: true });
    await t.run("app.quit");
    await t.press("Keep running in background");
    expect(t.view.frame()).toContain("Waiting for runtime confirmation\u2026");
    await t.press("Stop and quit");
    expect(t.log).toEqual(["quit continue"]);
    expect(t.exits).toEqual([]);
    t.release();
    await new Promise((done) => setTimeout(done, 0));
    await t.settle();
    expect(t.exits).toEqual(["exit"]);
  });

  it("stays open and says why when the runtime refuses", async () => {
    const t = await mount({ refuse: "the runtime did not confirm" });
    await t.run("app.quit");
    await t.press("Stop and quit");
    expect(t.view.frame()).toContain("the runtime did not confirm");
    expect(t.view.frame()).toContain("Quit with work running?");
    expect(t.exits).toEqual([]);
  });
});

const waitFor = async (t: Awaited<ReturnType<typeof mount>>, done: () => boolean) => {
  for (let turn = 0; turn < 200 && !done(); turn += 1) {
    await new Promise((tick) => setTimeout(tick, 5));
    await t.settle();
  }
};

describe("quitting while the runtime does not answer", () => {
  // A short wait keeps the tests fast; the setting is the only clock in play.
  const quick = { quit: { runtimeWaitMs: 200 } } as const;

  it("leaves when the runtime never says whether work runs", async () => {
    const t = await mount({ state: "silent" });
    t.config.set(configWith(quick));
    void t.run("app.quit");
    await waitFor(t, () => t.exits.length > 0);
    expect(t.exits).toEqual(["exit"]);
    expect(t.log).toEqual([]);
  });

  it("leaves when the runtime refuses to say whether work runs", async () => {
    const t = await mount({ state: new Error("plugin reconciliation failed") });
    await t.run("app.quit");
    expect(t.exits).toEqual(["exit"]);
  });

  it("leaves on a second quit while the first still waits, without waiting out the clock", async () => {
    const t = await mount({ state: "silent" });
    void t.control.request();
    await t.control.request();
    expect(t.exits).toEqual(["exit"]);
  });

  it("says why when a remembered choice cannot be carried out, and stays", async () => {
    const t = await mount({ choice: "stop", hold: "forever" });
    t.config.set(configWith(quick));
    void t.run("app.quit");
    await waitFor(t, () => t.view.frame().includes("did not answer"));
    expect(t.view.frame()).toContain("the runtime did not answer in 200 ms");
    expect(t.view.frame()).toContain("Quit with work running?");
    expect(t.exits).toEqual([]);
  });
});

describe("the quit preference", () => {
  it("shows the remembered choice and changes it from the dialog", async () => {
    const t = await mount({ choice: "stop" });
    await t.run("quit.settings");
    expect(t.view.frame()).toContain("When quitting with work: Stop and quit");
    await t.press("Ask each time");
    expect(t.log).toEqual(["remember null"]);
    expect(t.view.frame()).toContain("When quitting with work: Ask each time");
    await t.press("Keep running in background");
    expect(t.log).toEqual(["remember null", "remember continue"]);
    expect(t.view.frame()).toContain("When quitting with work: Keep running in background");
    await t.press("Close settings");
    expect(t.view.frame()).not.toContain("Quit settings");
    expect(t.exits).toEqual([]);
  });
});

describe("the quit settings", () => {
  it("change the words, the marks and whether the choice starts remembered", async () => {
    const t = await mount();
    t.config.set(
      configWith({
        quit: {
          title: "Leave now?",
          backgroundLabel: "Carry on without me",
          rememberLabel: "Always",
          markOn: "(*)",
          markOff: "( )",
          rememberDefault: true,
        },
      }),
    );
    await t.settle();
    await t.run("app.quit");
    const frame = t.view.frame();
    expect(frame).toContain("Leave now?");
    expect(frame).toContain("Carry on without me");
    expect(frame).toContain("(*) Always");
    await t.press("Carry on without me");
    expect(t.log).toEqual(["remember continue", "quit continue"]);
  });
});
