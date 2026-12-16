import { afterEach, describe, expect, it } from "vitest";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { mountShell } from "./testing.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const lineOf = (frame: string, needle: string): number =>
  frame.split("\n").findIndex((line) => line.includes(needle));

describe("Wave 2A shell header, sidebars, right rail, and banner flow", () => {
  it("header renders active session title, header.items, model chip, settings, panels toggle, and Commands Ctrl+K", async () => {
    const ran: string[] = [];
    const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 36 });
    mounted = t;
    t.app.set((state) => ({
      ...state,
      runtime: {
        profile: "Default",
        workspace: "/work/sypi",
        model: "claude-4",
      },
    }));
    t.client.push({
      type: "session.opened",
      sessionId: "s1",
      seq: 1,
      title: "Refactor shell",
    });
    t.client.flush();
    t.client.switchSession("s1");
    t.actions.provide({
      id: "session.rename",
      run: () => void ran.push("rename"),
    });
    t.slots.register({
      slot: "header.items",
      owner: "plugin:badge",
      op: { kind: "add" },
      render: () => <span>LIVE-PLUGIN</span>,
    });
    await t.settle();

    const frame = t.view.frame();
    expect(frame).toContain("Refactor shell");
    expect(frame).toContain("LIVE-PLUGIN");
    expect(frame).toContain("claude-4");
    expect(frame).toContain("Commands");
    expect(frame).toContain("ctrl+k");
    expect(t.view.queryByRole("button", { name: "Settings" })).not.toBeNull();
    expect(t.view.queryByRole("button", { name: "Panels" })).not.toBeNull();

    await t.view.user.press(t.view.getByRole("button", { name: "Rename session: Refactor shell" }));
    expect(ran).toEqual(["rename"]);
  });

  it("header folds cleanly at 50x30 without clipping or overflow", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 50, rows: 30 });
    mounted = t;
    t.app.set((state) => ({
      ...state,
      runtime: { profile: "Default", workspace: "/work/sypi", model: "gpt-5" },
    }));
    t.client.push({
      type: "session.opened",
      sessionId: "s1",
      seq: 1,
      title: "Mobile check",
    });
    t.client.flush();
    t.client.switchSession("s1");
    await t.settle();

    const frame = t.view.frame();
    // Sessions folds into the one menu with the rest, so only the panels toggle remains.
    expect(t.view.queryByRole("button", { name: "Sessions" })).toBeNull();
    // Settings folds into the one menu, which stays.
    expect(t.view.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(t.view.queryByRole("button", { name: "Panels" })).not.toBeNull();
    expect(t.view.queryByRole("button", { name: "Menu" })).not.toBeNull();
    // Commands folds to icon-only on narrow (<60 cols).
    expect(frame).not.toContain("Commands");
    expect(frame).not.toContain("ctrl+k");
    // Every line fits within 50 columns.
    for (const line of frame.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(50);
    }
  });

  it("left SessionSidebar renders New session, active session highlight, panels disclosure, and workspace footer", async () => {
    const ran: string[] = [];
    const t = await mountShell([sidebarsFeature], {}, { columns: 150, rows: 40 }, { right: true });
    mounted = t;
    t.app.set((state) => ({
      ...state,
      runtime: { profile: "Default", workspace: "/Users/dev/sypi" },
    }));
    t.client.push(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "Alpha build" },
      { type: "session.opened", sessionId: "s2", seq: 2, title: "Bug triage" },
    );
    t.client.flush();
    t.client.switchSession("s1");
    t.actions.provide({
      id: "session.new",
      run: () => void ran.push("new"),
    });
    await t.settle();

    const frame = t.view.frame();
    expect(frame).toContain("New session");
    expect(frame).toContain("Sessions");
    expect(frame).toContain("Alpha build");
    expect(frame).toContain("Bug triage");
    expect(frame).toContain("Sidebar panels");
    expect(frame).toContain("LEFTBAR");
    expect(frame).toContain("sypi");
    expect(frame).toContain("/Users/dev/sy\u2026");
    expect(t.view.queryByRole("button", { name: "Workspace settings" })).not.toBeNull();

    // Clicking New session dispatches session.new.
    await t.view.user.press(t.view.getByRole("button", { name: "New session" }));
    expect(ran).toEqual(["new"]);

    // Clicking another session switches activeSessionId cleanly.
    const order = (): number[] =>
      ["Alpha build", "Bug triage"].map((title) => t.view.frame().lastIndexOf(title));
    const before = order();
    await t.view.user.press(t.view.getByRole("button", { name: "Bug triage" }));
    await t.settle();
    expect(t.client.get().activeSessionId).toBe("s2");
    // The list keeps its order: the session you opened does not float to the top.
    expect(Math.sign(order()[0]! - order()[1]!)).toBe(Math.sign(before[0]! - before[1]!));
  });

  it("left SessionSidebar keeps the Checkpoints group, with a count of 0 and an empty line, before any turn changed files", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 150, rows: 40 }, { right: true });
    mounted = t;
    t.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "Quiet" });
    t.client.flush();
    t.client.switchSession("s1");
    await t.settle();
    const frame = t.view.frame();
    expect(frame).toContain("Checkpoints");
    expect(frame).toContain("None yet");
    expect(frame.indexOf("Checkpoints")).toBeLessThan(frame.indexOf("Notifications"));
  });

  it("left SessionSidebar lists the turns that changed files as Checkpoints, newest first", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 150, rows: 40 }, { right: true });
    mounted = t;
    const S = "s1";
    let seq = 0;
    const turn = (n: number, prompt: string, files: readonly string[]) => [
      {
        sessionId: S,
        seq: ++seq,
        type: "message.started" as const,
        messageId: `u${n}`,
        role: "user" as const,
      },
      {
        sessionId: S,
        seq: ++seq,
        type: "block.delta" as const,
        messageId: `u${n}`,
        blockId: `ub${n}`,
        text: prompt,
      },
      {
        sessionId: S,
        seq: ++seq,
        type: "message.started" as const,
        messageId: `a${n}`,
        role: "assistant" as const,
      },
      ...files.flatMap((path, i) => [
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.started" as const,
          messageId: `a${n}`,
          toolCallId: `t${n}-${i}`,
          name: "edit",
          input: JSON.stringify({ path }),
        },
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.finished" as const,
          toolCallId: `t${n}-${i}`,
          ok: true,
        },
      ]),
    ];
    t.client.push(
      {
        type: "session.opened",
        sessionId: S,
        seq: ++seq,
        title: "Alpha build",
      },
      ...turn(1, "fix retry", ["a.ts", "b.ts"]),
      ...turn(2, "just explain it", []),
      ...turn(3, "rename it", ["c.ts"]),
    );
    t.client.flush();
    t.client.switchSession(S);
    await t.settle();
    const frame = t.view.frame();
    expect(frame).toContain("Checkpoints");
    expect(frame).toMatch(/Turn 3 \u00b7 rename it\s+1f/u);
    expect(frame).toMatch(/Turn 1 \u00b7 fix retry\s+2f/u);
    expect(frame).not.toContain("Turn 2");
    expect(frame.indexOf("Turn 3")).toBeLessThan(frame.indexOf("Turn 1"));
  });

  it("left SessionSidebar opens as a slide-over drawer on narrow 50x30 via sidebar.left.toggle", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 50, rows: 30 });
    mounted = t;
    t.client.push({
      type: "session.opened",
      sessionId: "s1",
      seq: 1,
      title: "Narrow chat",
    });
    t.client.flush();
    t.client.switchSession("s1");
    await t.settle();

    expect(t.view.frame()).not.toContain("New session");
    await t.actions.run("sidebar.left.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("New session");
    expect(t.view.frame()).toContain("Narrow chat");

    await t.actions.run("sidebar.left.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("New session");
  });

  it("right RightRail switches between Todos, Changes, and Jobs tabs and closes cleanly", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 150, rows: 40 }, { right: true });
    mounted = t;
    t.slots.restoreDefaultLayout();
    t.slots.declare("sidebar.right", () => null);
    t.slots.register({
      slot: "sidebar.right",
      owner: "todos",
      op: { kind: "add" },
      render: () => <span>TODOS-BODY</span>,
    });
    t.slots.register({
      slot: "sidebar.right",
      owner: "changes",
      op: { kind: "add" },
      render: () => <span>CHANGES-BODY</span>,
    });
    t.slots.register({
      slot: "sidebar.right",
      owner: "jobs",
      op: { kind: "add" },
      render: () => <span>JOBS-BODY</span>,
    });
    t.client.push({
      type: "todo.updated",
      sessionId: "s1",
      seq: 1,
      phases: [
        {
          name: "Work",
          items: [
            { content: "Task A", status: "pending" },
            { content: "Task B", status: "done" },
          ],
        },
      ],
    });
    t.client.flush();
    t.client.switchSession("s1");
    await t.settle();

    // Defaults to Todos tab with live count 2.
    expect(t.view.frame()).toContain("Todos 2");
    expect(t.view.frame()).toContain("TODOS-BODY");
    expect(t.view.frame()).not.toContain("CHANGES-BODY");

    // Switch to Changes tab.
    await t.view.user.press(t.view.getByRole("tab", { name: "Changes" }));
    await t.settle();
    expect(t.view.frame()).toContain("CHANGES-BODY");
    expect(t.view.frame()).not.toContain("TODOS-BODY");

    // Switch to Jobs tab.
    await t.view.user.press(t.view.getByRole("tab", { name: "Jobs" }));
    await t.settle();
    expect(t.view.frame()).toContain("JOBS-BODY");
    expect(t.view.frame()).not.toContain("CHANGES-BODY");

    // Close button collapses the right rail cleanly.
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.view.frame()).not.toContain("JOBS-BODY");
  });

  it("right RightRail gives the outline its own tab beside Todos", async () => {
    const t = await mountShell(
      [sidebarsFeature],
      { layout: { rightSidebarWidth: 60 } },
      { columns: 150, rows: 40 },
      { right: true },
    );
    mounted = t;
    t.slots.restoreDefaultLayout();
    t.slots.declare("sidebar.right", () => null);
    for (const owner of ["todos", "outline"]) {
      t.slots.register({
        slot: "sidebar.right",
        owner,
        op: { kind: "add" },
        render: () => <span>{owner.toUpperCase()}-BODY</span>,
      });
    }
    await t.settle();
    expect(t.view.frame()).toContain("TODOS-BODY");
    expect(t.view.frame()).not.toContain("OUTLINE-BODY");
    await t.view.user.press(t.view.getByRole("tab", { name: "Outline" }));
    await t.settle();
    expect(t.view.frame()).toContain("OUTLINE-BODY");
    expect(t.view.frame()).not.toContain("TODOS-BODY");
  });

  it("chat.banner renders in flow above transcript without overlapping it", async () => {
    const t = await mountShell([sidebarsFeature], {}, { columns: 120, rows: 36 });
    mounted = t;
    t.slots.register({
      slot: "chat.banner",
      owner: "offline",
      op: { kind: "add" },
      render: () => <span>OFFLINE-BANNER-NOTICE</span>,
    });
    await t.settle();

    const frame = t.view.frame();
    const bannerRow = lineOf(frame, "OFFLINE-BANNER-NOTICE");
    const transcriptRow = lineOf(frame, "TRANSCRIPT");
    expect(bannerRow).toBeGreaterThanOrEqual(0);
    expect(transcriptRow).toBeGreaterThan(bannerRow);
  });
});
