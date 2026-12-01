import { describe, expect, it } from "vitest";
import { fakeSources, listed, mount, textOf, until, workspaceWithGit } from "./harness.tsx";
import { rmSync } from "node:fs";

const withAddresses = () => ({
  ...fakeSources(async () => listed).sources,
  addresses: async (kind: string) => ({
    kinds: ["agents", "notion"],
    entries:
      kind === "agents"
        ? [
            { path: "peers", detail: "other sessions" },
            { path: "c-1", detail: "Reviewer: running" },
          ]
        : [],
  }),
});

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
      expect(mounted.view.frame()).toContain("@src/main.ts");
      expect(mounted.view.frame()).not.toContain("@src/model.ts");
      expect(mounted.sent).toEqual([]);
    } finally {
      await mounted.view.unmount();
      rmSync(workspace, { recursive: true });
    }
  });

  it("a tap on a completion row inserts it, and the row is a three-row target on a phone", async () => {
    const workspace = workspaceWithGit();
    const mounted = await mount({}, { workspace, columns: 45 });
    try {
      await mounted.view.user.keyboard("@src/");
      await until(mounted, "@src/model.ts");
      const lines = mounted.view.frame().split("\n");
      const at = (text: string): number => lines.findIndex((line) => line.includes(text));
      expect(Math.abs(at("@src/model.ts") - at("@src/main.ts"))).toBeGreaterThanOrEqual(3);
      await mounted.view.user.press(mounted.view.getByRole("button", { name: "@src/main.ts" }));
      expect(mounted.view.frame()).toContain("@src/main.ts");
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
    const mounted = await mount(
      { composer: { fileEnabled: false, shellEnabled: false } },
      { sources: fake.sources },
    );
    try {
      await mounted.view.user.keyboard("@src");
      await mounted.settle();
      expect(mounted.view.frame()).not.toContain("@src/main.ts");
      expect(fake.paths).toBe(0);
      await mounted.view.user.keyboard("{Enter}");
      expect(mounted.sent).toEqual(["@src"]);
      await mounted.view.user.keyboard("!ls{Enter}");
      expect(mounted.sent).toEqual(["@src", "!ls"]);
      expect(fake.commands).toEqual([]);
    } finally {
      await mounted.view.unmount();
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

  describe("meta addresses", () => {
    it("@ag completes the kind, then its ids, and the mention is sent as typed", async () => {
      const mounted = await mount({}, { sources: withAddresses() });
      try {
        await mounted.view.user.keyboard("@ag");
        await until(mounted, "@agents/");
        await mounted.view.user.keyboard("{Enter}");
        await until(mounted, "@agents/peers");
        expect(mounted.view.frame()).toContain("Reviewer: running");
        await mounted.view.user.keyboard("{Enter}{Enter}");
        expect(mounted.sent).toEqual(["@agents/peers"]);
      } finally {
        await mounted.view.unmount();
      }
    });

    it("offers a package's own kind from the runtime's list", async () => {
      const mounted = await mount({}, { sources: withAddresses() });
      try {
        await mounted.view.user.keyboard("@no");
        await until(mounted, "@notion/");
        expect(mounted.view.frame()).toContain("a package's own kind");
      } finally {
        await mounted.view.unmount();
      }
    });

    it("addresses.complete = false leaves @ to files alone", async () => {
      const mounted = await mount({ addresses: { complete: false } }, { sources: withAddresses() });
      try {
        await mounted.view.user.keyboard("@src/");
        await until(mounted, "@src/main.ts");
        await mounted.view.user.keyboard("{Escape}{Backspace}{Backspace}{Backspace}{Backspace}");
        await mounted.view.user.keyboard("ag");
        await mounted.settle();
        expect(mounted.view.frame()).not.toContain("@agents/");
      } finally {
        await mounted.view.unmount();
      }
    });
  });
});
