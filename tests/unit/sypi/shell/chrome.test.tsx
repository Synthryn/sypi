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

describe("shell header, sidebars, right rail and banner", () => {
  it("the header shows the session title, plugin items, model, Settings, Panels and Commands", async () => {
    const ran: string[] = [];
    // The title shows while the sidebar is not there to say it.
    const t = await mountShell([sidebarsFeature], {}, { columns: 140, rows: 36 }, { left: false });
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
    expect(frame).toContain("Ctrl+K");
    expect(t.view.queryByRole("button", { name: "Settings" })).not.toBeNull();
    expect(t.view.queryByRole("button", { name: "Panels" })).not.toBeNull();

    await t.view.user.press(t.view.getByRole("button", { name: "Rename session: Refactor shell" }));
    expect(ran).toEqual(["rename"]);
  });

  it("the header folds at 50x30 without any line overflowing", async () => {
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
    expect(t.view.queryByRole("button", { name: "Sessions" })).toBeNull();
    expect(t.view.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(t.view.queryByRole("button", { name: "Panels" })).not.toBeNull();
    expect(t.view.queryByRole("button", { name: "Menu" })).not.toBeNull();
    expect(frame).not.toContain("Commands");
    expect(frame).not.toContain("Ctrl+K");
    const lines = frame.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(50);
    }
  });

  it("the session sidebar starts and switches sessions without reordering the list", async () => {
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
    // The header has the Settings button, so the foot does not repeat it.
    expect(t.view.queryByRole("button", { name: "Workspace settings" })).toBeNull();

    await t.view.user.press(t.view.getByRole("button", { name: "New session" }));
    expect(ran).toEqual(["new"]);

    const order = (): number => {
      const now = t.view.frame();
      return Math.sign(now.lastIndexOf("Alpha build") - now.lastIndexOf("Bug triage"));
    };
    const before = order();
    await t.view.user.press(t.view.getByRole("button", { name: "Bug triage" }));
    await t.settle();
    expect(t.client.get().activeSessionId).toBe("s2");
    // The list keeps its order: the session you opened does not float to the top.
    expect(order()).toBe(before);
  });

  it("the session sidebar keeps an empty Checkpoints group before any turn changed files", async () => {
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

  it("the session sidebar lists the turns that changed files as Checkpoints, newest first", async () => {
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
    expect(frame).toMatch(/Turn 2 \u00b7 rename it\s+1f/u);
    expect(frame).toMatch(/Turn 1 \u00b7 fix retry\s+2f/u);
    expect(frame).not.toContain("Turn 3");
    expect(frame.indexOf("Turn 2")).toBeLessThan(frame.indexOf("Turn 1"));
  });

  it("the session sidebar opens as a drawer at 50x30 and closes again", async () => {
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

  it("the right rail switches between Todos, Changes and Jobs, and closes", async () => {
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

    expect(t.view.frame()).toContain("Todos 2");
    expect(t.view.frame()).toContain("TODOS-BODY");
    expect(t.view.frame()).not.toContain("CHANGES-BODY");

    await t.view.user.press(t.view.getByRole("tab", { name: "Changes" }));
    await t.settle();
    expect(t.view.frame()).toContain("CHANGES-BODY");
    expect(t.view.frame()).not.toContain("TODOS-BODY");

    await t.view.user.press(t.view.getByRole("tab", { name: "Jobs" }));
    await t.settle();
    expect(t.view.frame()).toContain("JOBS-BODY");
    expect(t.view.frame()).not.toContain("CHANGES-BODY");

    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.view.frame()).not.toContain("JOBS-BODY");
  });

  it("the right rail gives the outline its own tab beside Todos", async () => {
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

  it("a chat banner sits above the transcript without overlapping it", async () => {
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
