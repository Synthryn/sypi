import { describe, expect, it, vi } from "vitest";
import { fakeSources, listed, mount, textOf, until, workspaceWithGit } from "./harness.tsx";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";

describe("composer prefix completion", () => {
  it("@src/ma lists workspace files, Enter inserts the mention and ignored files stay out", async () => {
    const workspace = workspaceWithGit();
    const mounted = await mount({}, { workspace });
    try {
      await mounted.view.user.keyboard("@src/");
      await until(mounted, "@src/main.ts");
      expect(mounted.view.frame()).not.toContain("debug.log");
      await mounted.view.user.keyboard("ma");
      await until(mounted, "@src/main.ts");
      expect(mounted.view.frame()).not.toContain("@src/model.ts");
      await mounted.view.user.keyboard("{Enter}");
      expect(selectDraft(mounted.client.get(), "").trim()).toBe("@src/main.ts");
      expect(mounted.view.frame()).not.toContain("@src/model.ts");
      expect(mounted.sent).toEqual([]);
    } finally {
      await mounted.view.unmount();
      rmSync(workspace, { recursive: true });
    }
  });

  it("a tap on a completion row inserts it, and the rows are one row tall on a phone too", async () => {
    const workspace = workspaceWithGit();
    const mounted = await mount({}, { workspace, columns: 45 });
    try {
      await mounted.view.user.keyboard("@src/");
      await until(mounted, "@src/model.ts");
      const lines = mounted.view.frame().split("\n");
      const at = (text: string): number => lines.findIndex((line) => line.includes(text));
      expect(Math.abs(at("@src/model.ts") - at("@src/main.ts"))).toBe(1);
      await mounted.view.user.press(mounted.view.getByRole("button", { name: "@src/main.ts" }));
      expect(selectDraft(mounted.client.get(), "").trim()).toBe("@src/main.ts");
    } finally {
      await mounted.view.unmount();
      rmSync(workspace, { recursive: true });
    }
  });

  it("a folder can be entered and its files chosen", async () => {
    const workspace = workspaceWithGit();
    const mounted = await mount({}, { workspace });
    try {
      await mounted.view.user.keyboard("@doc");
      await until(mounted, "@docs/");
      await mounted.view.user.keyboard("{Enter}");
      await until(mounted, "@docs/readme.md");
      await mounted.view.user.keyboard("{Enter}");
      await mounted.view.user.keyboard("{Enter}");
      expect(mounted.sent).toEqual(["@docs/readme.md"]);
    } finally {
      await mounted.view.unmount();
      rmSync(workspace, { recursive: true });
    }
  });

  it("$ lists skills with their descriptions and Enter inserts the choice", async () => {
    const mounted = await mount({}, { sources: fakeSources(async () => listed).sources });
    try {
      await mounted.view.user.keyboard("use $rel");
      await until(mounted, "Ship the release");
      expect(mounted.view.frame()).not.toContain("Review a change");
      await mounted.view.user.keyboard("{Enter}");
      await mounted.view.user.keyboard("now{Enter}");
      expect(mounted.sent).toEqual(["use $release now"]);
    } finally {
      await mounted.view.unmount();
    }
  });

  it("!ls starts the command in the runtime and leaves the output to it", async () => {
    const fake = fakeSources(async () => listed);
    const mounted = await mount({}, { sources: fake.sources });
    try {
      mounted.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
      mounted.client.flush();
      mounted.client.switchSession("s1");
      await mounted.view.user.keyboard("!ls -a{Enter}");
      await mounted.settle();
      expect(fake.commands).toEqual([{ command: "ls -a", addToContext: true }]);
      expect(mounted.sent).toEqual([]);
      expect(textOf(mounted.client)).toBe("");
      expect(mounted.view.frame()).not.toContain("!ls -a");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("a refused shell command keeps the text and says why", async () => {
    const fake = fakeSources(async () => ({ ok: false, reason: "denied by approval mode" }));
    const mounted = await mount({}, { sources: fake.sources });
    try {
      mounted.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
      mounted.client.flush();
      mounted.client.switchSession("s1");
      await mounted.view.user.keyboard("!rm x{Enter}");
      await mounted.settle();
      expect(mounted.view.frame()).toContain("denied by approval mode");
      expect(mounted.view.frame()).toContain("!rm x");
      expect(textOf(mounted.client)).toBe("");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("the share setting and a doubled prefix decide whether the output goes to the model", async () => {
    const fake = fakeSources(async () => listed);
    const mounted = await mount(
      { composer: { shellAddToContext: false } },
      { sources: fake.sources },
    );
    try {
      mounted.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
      mounted.client.flush();
      mounted.client.switchSession("s1");
      await mounted.view.user.keyboard("!ls{Enter}");
      await mounted.settle();
      await mounted.view.user.keyboard("!!pwd{Enter}");
      await mounted.settle();
      expect(fake.commands).toEqual([
        { command: "ls", addToContext: false },
        { command: "pwd", addToContext: true },
      ]);
    } finally {
      await mounted.view.unmount();
    }
  });

  it("the composer.shell action runs a command as typed `!` lines do, and refuses without a session or command", async () => {
    const fake = fakeSources(async () => listed);
    const mounted = await mount(
      { composer: { shellAddToContext: false } },
      { sources: fake.sources },
    );
    try {
      expect(await mounted.actions.run("composer.shell", "ls")).toMatchObject({ ok: false });
      mounted.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
      mounted.client.flush();
      mounted.client.switchSession("s1");
      expect(await mounted.actions.run("composer.shell", "  ")).toMatchObject({ ok: false });
      expect(await mounted.actions.run("composer.shell", "ls -a")).toEqual({ ok: true });
      expect(fake.commands).toEqual([{ command: "ls -a", addToContext: false }]);
    } finally {
      await mounted.view.unmount();
    }
  });

  it("turning a prefix off stops its popover, and the shell line is sent as text", async () => {
    const fake = fakeSources(async () => listed);
    // The composer lists the workspace ahead of the first `@` on an idle timer; run that clock here.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mounted = await mount(
      { composer: { fileEnabled: false, shellEnabled: false } },
      { sources: fake.sources },
    );
    try {
      await mounted.view.user.keyboard("@src");
      await mounted.settle();
      expect(mounted.view.frame()).not.toContain("@src/main.ts");
      await vi.runAllTimersAsync();
      expect(fake.paths).toBe(0);
      await mounted.view.user.keyboard("{Enter}");
      expect(mounted.sent).toEqual(["@src"]);
      await mounted.view.user.keyboard("!ls{Enter}");
      expect(mounted.sent).toEqual(["@src", "!ls"]);
      expect(fake.commands).toEqual([]);
    } finally {
      await mounted.view.unmount();
      vi.useRealTimers();
    }
  });

  it("the prefix characters are settings", async () => {
    const fake = fakeSources(async () => listed);
    const mounted = await mount({ composer: { skillPrefix: "%" } }, { sources: fake.sources });
    try {
      await mounted.view.user.keyboard("$rel");
      await mounted.settle();
      expect(mounted.view.frame()).not.toContain("Ship the release");
      await mounted.view.user.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}%rel");
      await until(mounted, "%release");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("a renamed command completes under its new name and keeps the old one as an alias", async () => {
    const mounted = await mount({
      actions: { commands: { "model.pick": { rename: "llm", title: "Pick a brain" } } },
    });
    try {
      await mounted.view.user.keyboard("/ll");
      const frame = mounted.view.frame();
      expect(frame).toContain("/llm");
      expect(frame).toContain("/model");
      expect(frame).toContain("Pick a brain");
      expect(frame).not.toContain("Choose model");
    } finally {
      await mounted.view.unmount();
    }
  });

  describe("meta kinds are the agent's, not the user's", () => {
    it("@ag offers the workspace folder named agents, never an address kind", async () => {
      const workspace = workspaceWithGit();
      mkdirSync(join(workspace, "agents"));
      writeFileSync(join(workspace, "agents", "plan.md"), "x");
      const mounted = await mount({}, { workspace });
      try {
        await mounted.view.user.keyboard("@ag");
        await until(mounted, "@agents/");
        expect(mounted.view.frame()).not.toContain("other sessions");
        expect(mounted.view.frame()).not.toContain("a package's own kind");
      } finally {
        await mounted.view.unmount();
      }
    });
  });
});

describe("completion and a screen reader", () => {
  it("names the highlighted row on the message box, and nothing once the menu closes", async () => {
    const mounted = await mount({});
    try {
      await mounted.view.user.keyboard("/");
      const first = mounted.view.getByRole("option", { posInSet: 1, selected: true });
      const second = mounted.view.getByRole("option", { posInSet: 2, selected: false });
      const box = (name: string) => mounted.view.queryByRole("textbox", { activeDescendant: name });
      expect(box(first.name ?? "")).not.toBeNull();
      await mounted.view.user.keyboard("{ArrowDown}");
      expect(box(second.name ?? "")).not.toBeNull();
      await mounted.view.user.keyboard("{Escape}");
      expect(mounted.view.queryByRole("option")).toBeNull();
      expect(mounted.view.queryByRole("textbox", { activeDescendant: /./u })).toBeNull();
    } finally {
      await mounted.view.unmount();
    }
  });
});
