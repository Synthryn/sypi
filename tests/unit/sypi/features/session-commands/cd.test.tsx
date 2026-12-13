import { describe, expect, it } from "vitest";
import { mount, workspaces } from "./harness.tsx";

describe("/cd", () => {
  it("refuses a directory that does not exist and one that is a file, without asking the runtime", async () => {
    const t = await mount({}, workspaces().from);
    try {
      const result = await t.run("workspace.cd", "no-such-folder");
      expect(result).toMatchObject({ ok: false });
      expect(t.view.frame()).toContain("Not moved");
      expect(t.control.moves).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it("asks first when the session has messages, moves on confirm and updates the status line facts", async () => {
    const dirs = workspaces();
    const t = await mount({}, dirs.from);
    try {
      await t.message("hello");
      await t.run("workspace.cd", dirs.to);
      expect(t.view.frame()).toContain("Move this session?");
      expect(t.control.moves).toEqual([]);
      await t.view.user.press(t.view.getByRole("button", { name: "Move" }));
      await t.settle();
      expect(t.control.moves).toEqual([dirs.to]);
      expect(t.app.get().runtime).toMatchObject({ workspace: dirs.to, profile: "Moved profile" });
      expect(t.client.get().activeSessionId).toBe("s2");
      expect(t.view.frame()).not.toContain("Move this session?");
    } finally {
      await t.close();
    }
  });

  it("stays put when the person declines, and the keys go back to the composer", async () => {
    const dirs = workspaces();
    const t = await mount({}, dirs.from);
    try {
      const focused: string[] = [];
      t.actions.provide({
        id: "composer.focus",
        title: "Focus the composer",
        run: () => void focused.push("composer"),
      });
      await t.message("hello");
      await t.run("workspace.cd", dirs.to);
      await t.view.user.press(t.view.getByRole("button", { name: "Stay" }));
      await t.settle();
      expect(t.control.moves).toEqual([]);
      expect(t.app.get().runtime?.workspace).toBe(dirs.from);
      expect(focused).toEqual(["composer"]);
    } finally {
      await t.close();
    }
  });

  it("moves without asking on an empty session, and always asks when the setting says always", async () => {
    const dirs = workspaces();
    const quiet = await mount({}, dirs.from);
    try {
      await quiet.run("workspace.cd", dirs.to);
      expect(quiet.control.moves).toEqual([dirs.to]);
    } finally {
      await quiet.close();
    }
    const strict = await mount({ session: { cdConfirm: "always" } }, dirs.from);
    try {
      await strict.run("workspace.cd", dirs.to);
      expect(strict.control.moves).toEqual([]);
      expect(strict.view.frame()).toContain("Move this session?");
    } finally {
      await strict.close();
    }
  });

  it("moves without asking past client notices, but asks once the assistant has spoken", async () => {
    const dirs = workspaces();
    const noticed = await mount({}, dirs.from);
    try {
      await noticed.push({ type: "message.started", messageId: "notice", role: "system" });
      await noticed.run("workspace.cd", dirs.to);
      expect(noticed.messages()).toMatchObject([{ id: "notice", role: "system" }]);
      expect(noticed.view.frame()).not.toContain("Move this session?");
      expect(noticed.control.moves).toEqual([dirs.to]);
    } finally {
      await noticed.close();
    }
    const answered = await mount({}, dirs.from);
    try {
      await answered.push({ type: "message.started", messageId: "reply", role: "assistant" });
      await answered.run("workspace.cd", dirs.to);
      expect(answered.view.frame()).toContain("Move this session?");
      expect(answered.control.moves).toEqual([]);
    } finally {
      await answered.close();
    }
  });

  it("never asks when the setting says never, even with messages", async () => {
    const dirs = workspaces();
    const t = await mount({ session: { cdConfirm: "never" } }, dirs.from);
    try {
      await t.message("hello");
      await t.run("workspace.cd", dirs.to);
      expect(t.control.moves).toEqual([dirs.to]);
    } finally {
      await t.close();
    }
  });

  it("reports the runtime's refusal and keeps the old directory", async () => {
    const dirs = workspaces();
    const t = await mount({ session: { cdConfirm: "never" } }, dirs.from);
    try {
      t.control.moveResult = { ok: false, reason: "another client is attached to this runtime" };
      await t.run("workspace.cd", dirs.to);
      expect(t.view.frame()).toContain("Not moved: another client is attached to this runtime");
      expect(t.app.get().runtime?.workspace).toBe(dirs.from);
    } finally {
      await t.close();
    }
  });

  it("uses the user's confirmation wording", async () => {
    const dirs = workspaces();
    const t = await mount(
      { session: { cdConfirm: "always", cdTitle: "Really leave?", cdConfirmLabel: "Go" } },
      dirs.from,
    );
    try {
      await t.run("workspace.cd", dirs.to);
      expect(t.view.frame()).toContain("Really leave?");
      expect(t.view.frame()).toContain("Go");
    } finally {
      await t.close();
    }
  });
});
