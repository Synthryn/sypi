import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { keyBindings } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { alive, folder, mount, PROBE, script, unwrapped } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

/** Settings that make the lazygit pane run `file`. */
const lazygit = (file: string, extra: Record<string, unknown> = {}) => ({
  panes: { lazygitCommand: file, ...extra },
});

describe("panes package", () => {
  it("ends the program and its process when turned off, and brings the entries back when turned on", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      const pid = await t.grandchild();
      expect(alive(pid)).toBe(true);

      t.panes.setEnabled(false);
      await t.settle();
      await eventually(() => expect(alive(pid)).toBe(false));
      expect(t.view.frame()).not.toContain("MARK-fakegit");
      expect(t.actions.get("panes.lazygit.open")).toBeUndefined();
      expect(t.actions.get("split.pick")).toBeUndefined();

      t.panes.setEnabled(true);
      await t.panes.ready();
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("MARK-fakegit"));
    } finally {
      await t.view.unmount();
    }
  });
});

describe("panes: lazygit", () => {
  it("opens from its action, runs in the session workspace and shows what the program prints", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("MARK-fakegit"));
      expect(unwrapped(t.view.frame())).toContain(`cwd=${t.workspace} args=`);
      expect(t.view.frame()).toContain("lazygit");
    } finally {
      await t.view.unmount();
    }
  });

  it("is bound to alt+g, which the keymap can rebind", () => {
    const config = testConfig();
    const chordOf = (keymap: Record<string, { keys: string[] }>) =>
      keyBindings(config, { keymap, commands: {} }).find(
        (binding) => binding.id === "panes.lazygit.open",
      )?.keys;
    expect(chordOf({})).toEqual(["alt+g"]);
    expect(chordOf({ "panes.lazygit.open": { keys: ["ctrl+shift+g"] } })).toEqual(["ctrl+shift+g"]);
  });

  it("takes focus on open, and the escape chord hands it back to the composer", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("GC="));
      await t.view.user.keyboard("ab{Enter}");
      await eventually(() => expect(t.view.frame()).toContain("GOT=ab"));
      await t.view.user.keyboard("\u001c");
      await t.settle();
      await t.view.user.keyboard("zq");
      await t.settle();
      expect(t.view.frame()).toContain("zq");
      expect(t.view.frame()).not.toContain("GOT=zq");
      expect(t.view.frame()).toContain("MARK-fakegit");
    } finally {
      await t.view.unmount();
    }
  });

  it("closing the pane ends the program and the process it started", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      const pid = await t.grandchild();
      expect(alive(pid)).toBe(true);
      await t.actions.run("panes.close");
      await t.settle();
      await eventually(() => expect(alive(pid)).toBe(false));
      expect(t.view.frame()).not.toContain("MARK-fakegit");
    } finally {
      await t.view.unmount();
    }
  });

  it("switching session and moving the folder end it too", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      const first = await t.grandchild();
      t.client.switchSession("s2");
      await t.settle();
      await eventually(() => expect(alive(first)).toBe(false));
      expect(t.view.frame()).not.toContain("MARK-fakegit");

      await t.actions.run("panes.lazygit.open");
      await t.settle();
      const second = await t.grandchild();
      t.app.set((state) => ({
        ...state,
        runtime: { profile: "Default", workspace: folder() },
      }));
      await t.settle();
      await eventually(() => expect(alive(second)).toBe(false));
    } finally {
      await t.view.unmount();
    }
  });

  it("unmounting the app ends the process group", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    await t.actions.run("panes.lazygit.open");
    await t.settle();
    const pid = await t.grandchild();
    await t.view.unmount();
    await eventually(() => expect(alive(pid)).toBe(false));
  });

  it("opening it again focuses the open pane instead of starting a second program", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", PROBE)));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      const pid = await t.grandchild();
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      expect(alive(pid)).toBe(true);
      expect(t.view.frame().match(/MARK-fakegit/gu)).toHaveLength(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("says so when the program is missing, with the install hint from settings", async () => {
    const t = await mount({
      panes: { lazygitCommand: "sypi-no-such-lazygit", lazygitInstallHint: "Try the moon." },
    });
    try {
      const result = await t.actions.run("panes.lazygit.open");
      await t.settle();
      expect(result).toMatchObject({ ok: false });
      await eventually(() =>
        expect(t.view.frame()).toContain("sypi-no-such-lazygit is not installed."),
      );
      expect(t.view.frame()).toContain("Try the moon.");
    } finally {
      await t.view.unmount();
    }
  });

  it("tells the person when the program ends by itself", async () => {
    const bin = folder();
    const t = await mount(lazygit(script(bin, "fakegit", "echo done; exit 4"), { onExit: "keep" }));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("lazygit exited with 4"));
      t.setPanes({ exited: "gone ({code})" });
      await t.settle();
      expect(t.view.frame()).toContain("gone (4)");
    } finally {
      await t.view.unmount();
    }
  });
});

/** Runs until the test writes `<program>.go`. */
const UNTIL_TOLD = 'until [ -e "$0.go" ]; do sleep 0.02; done; ';

describe("panes: exit", () => {
  it("closes a pane whose program quit cleanly and focus goes back to the composer", async () => {
    const bin = folder();
    const program = script(bin, "fakegit", UNTIL_TOLD + "exit 0");
    const t = await mount(lazygit(program));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("full screen"));
      writeFileSync(`${program}.go`, "");
      await eventually(() => expect(t.view.frame()).not.toContain("full screen"));
      await t.settle();
      await t.view.user.keyboard("zq");
      await t.settle();
      expect(t.view.frame()).toContain("zq");
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps a failed pane with its exit state, gives focus back and restarts on request", async () => {
    const bin = folder();
    // The program ends only when the test says so, so the restarted one is still running when checked.
    const program = script(
      bin,
      "fakegit",
      'until [ -e "$0.go" ]; do sleep 0.02; done; rm "$0.go"; echo "run-$$"; exit 3',
    );
    const exit = (): void => writeFileSync(`${program}.go`, "");
    const t = await mount(lazygit(program, { onExit: "keep" }));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      exit();
      await eventually(() => expect(t.view.frame()).toContain("lazygit exited with 3."));
      await t.view.user.keyboard("zq");
      await t.settle();
      expect(t.view.frame()).toContain("zq");
      expect(t.view.frame()).toContain("restart");
      await t.actions.run("panes.restart");
      await t.settle();
      expect(t.view.frame()).not.toContain("exited with 3.");
      exit();
      await eventually(() => expect(t.view.frame()).toContain("exited with 3."));
    } finally {
      await t.view.unmount();
    }
  });

  it("closes a failed exit too when the setting says close", async () => {
    const bin = folder();
    const program = script(bin, "fakegit", UNTIL_TOLD + "exit 5");
    const t = await mount(lazygit(program, { onExit: "close" }));
    try {
      await t.actions.run("panes.lazygit.open");
      await t.settle();
      await eventually(() => expect(t.view.frame()).toContain("full screen"));
      writeFileSync(`${program}.go`, "");
      await eventually(() => expect(t.view.frame()).not.toContain("full screen"));
    } finally {
      await t.view.unmount();
    }
  });
});

/** For a test with the pane's own interval faked: it has to be moved for the program's output to be drawn. */
const drawn = (frame: () => string, text: string) =>
  eventually(async () => {
    await vi.advanceTimersByTimeAsync(50);
    expect(frame()).toContain(text);
  });

describe("panes: nvim", () => {
  it("puts the cursor on the line a path:line argument names", async () => {
    const bin = folder();
    const t = await mount({ panes: { nvimCommand: script(bin, "fakenvim", PROBE) } });
    try {
      await t.actions.run("panes.nvim.open", "src/app.ts:42");
      await t.settle();
      await eventually(() => expect(unwrapped(t.view.frame())).toContain("args=+42 src/app.ts"));
    } finally {
      await t.view.unmount();
    }
  });

  it("opens the file given, as a tab beside lazygit, and switches between them", async () => {
    const bin = folder();
    // The focus retry is the only interval here; running it by hand ends it without a real wait.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const t = await mount({
      panes: {
        lazygitCommand: script(bin, "fakegit", PROBE),
        nvimCommand: script(bin, "fakenvim", PROBE),
      },
    });
    try {
      await t.actions.run("panes.lazygit.open");
      await t.actions.run("panes.nvim.open", "src/app.ts");
      await t.settle();
      await drawn(() => unwrapped(t.view.frame()), "args=src/app.ts");
      expect(unwrapped(t.view.frame())).toContain("app.ts");
      // A new pane keeps asking for focus for a moment; a click after that is not taken back.
      await vi.advanceTimersByTimeAsync(1000);
      await t.view.user.press(t.view.getByRole("button", { name: "lazygit" }));
      await t.settle();
      await drawn(() => t.view.frame(), "MARK-fakegit");
      expect(t.view.frame()).not.toContain("MARK-fakenvim");
    } finally {
      vi.useRealTimers();
      await t.view.unmount();
    }
  });

  it("opens the file of the latest tool call when none is given, and from a tool card", async () => {
    const bin = folder();
    const t = await mount({ panes: { nvimCommand: script(bin, "fakenvim", PROBE) } });
    try {
      t.client.switchSession("s1");
      t.client.push(
        { type: "message.started", sessionId: "s1", seq: 1, messageId: "m1", role: "assistant" },
        {
          type: "toolcall.started",
          sessionId: "s1",
          seq: 2,
          messageId: "m1",
          toolCallId: "t1",
          name: "edit",
          input: JSON.stringify({ path: "lib/util.ts" }),
        },
      );
      t.client.flush();
      await t.settle();
      await t.view.user.press(t.view.getByRole("button", { name: "open in nvim" }));
      await t.settle();
      await eventually(() => expect(unwrapped(t.view.frame())).toContain("args=lib/util.ts"));
      await t.actions.run("panes.close");
      await t.actions.run("panes.nvim.open");
      await t.settle();
      await eventually(() => expect(unwrapped(t.view.frame())).toContain("args=lib/util.ts"));
    } finally {
      await t.view.unmount();
    }
  });

  it("takes its command arguments and tab title from settings", async () => {
    const bin = folder();
    const t = await mount({
      panes: {
        nvimCommand: script(bin, "fakenvim", PROBE),
        nvimArgs: "-R '+set number'",
        nvimTitle: "edit {path}",
      },
    });
    try {
      await t.actions.run("panes.nvim.open", "a/b.txt");
      await t.settle();
      await eventually(() =>
        expect(unwrapped(t.view.frame())).toContain("args=-R +set number a/b.txt"),
      );
      expect(t.view.frame()).toContain("edit b.txt");
    } finally {
      await t.view.unmount();
    }
  });

  it("hides the tool card button when its label is empty", async () => {
    const t = await mount({ panes: { openInEditorLabel: "" } });
    try {
      t.client.switchSession("s1");
      t.client.push(
        { type: "message.started", sessionId: "s1", seq: 1, messageId: "m1", role: "assistant" },
        {
          type: "toolcall.started",
          sessionId: "s1",
          seq: 2,
          messageId: "m1",
          toolCallId: "t1",
          name: "edit",
          input: JSON.stringify({ path: "lib/util.ts" }),
        },
      );
      t.client.flush();
      await t.settle();
      expect(t.view.frame()).toContain("lib/util.ts");
      expect(t.view.queryByRole("button", { name: "open in nvim" })).toBeNull();
    } finally {
      await t.view.unmount();
    }
  });
});
