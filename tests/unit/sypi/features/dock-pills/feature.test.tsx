import { afterEach, describe, expect, it } from "vitest";
import { dockPillsFeature } from "../../../../../apps/sypi/src/features/dock-pills/index.tsx";
import { bindPage } from "../../../../../apps/sypi/src/features/page.ts";
import { todos } from "../../../../../apps/sypi/src/features/todos/index.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { configWith, mountFeature } from "../testing.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  mounted?.uninstall();
  await mounted?.view.unmount();
  mounted = undefined;
});

async function mount(on: boolean) {
  const m = await mountFeature(dockPillsFeature(), ["session.pills"], {
    settings: { layout: { dockPills: on } },
    before: ({ slots }) => {
      slots.register({
        slot: "statusline.segment.acme.build",
        owner: "acme",
        op: { kind: "add" },
        render: () => "build ok",
      });
      slots.register({
        slot: "statusline.segment.acme.quiet",
        owner: "acme",
        op: { kind: "add" },
        render: () => "",
      });
    },
  });
  mounted = m;
  await m.settle();
  return m;
}

const plan = (done: number) => ({
  type: "todo.updated" as const,
  sessionId: "s1",
  seq: done + 1,
  phases: [
    {
      name: "P",
      items: ["a", "b", "c"].map((content, at) => ({
        content,
        status: at < done ? ("done" as const) : ("pending" as const),
      })),
    },
  ],
});

describe("dock pills", () => {
  it("draws nothing while layout.dockPills is off", async () => {
    const m = await mount(false);
    expect(m.slots.resolve("session.pills")).toHaveLength(0);
    expect(m.view.frame()).not.toContain("build ok");
  });

  it("shows a pill per segment with text, and follows the setting on and off", async () => {
    const m = await mount(false);
    m.config.set(configWith({ layout: { dockPills: true } }));
    await m.settle();
    expect(m.slots.resolve("session.pills")).toHaveLength(1);
    expect(m.view.frame()).toContain("[build ok]");
    expect(m.view.frame()).not.toContain("[]");
    m.config.set(configWith({ layout: { dockPills: false } }));
    await m.settle();
    expect(m.slots.resolve("session.pills")).toHaveLength(0);
    expect(m.view.frame()).not.toContain("build ok");
  });

  it("is hidden while a full-screen page is open", async () => {
    const m = await mount(true);
    expect(m.view.frame()).toContain("[build ok]");
    const open = createStore({ open: true });
    const stop = bindPage(
      m.slots,
      "test-page",
      open,
      () => <span>PAGE</span>,
      () => open.set({ open: false }),
    );
    await m.settle();
    expect(m.slots.resolve("session.pills")).toHaveLength(0);
    expect(m.view.frame()).not.toContain("build ok");
    stop();
  });

  it("shows the todo count as done/total and updates it", async () => {
    const m = await mount(true);
    const uninstall = todos.install({ ...m });
    m.client.switchSession("s1");
    m.emit(plan(1));
    await m.settle();
    expect(m.view.frame()).toContain("[1/3 todos]");
    m.emit(plan(2));
    await m.settle();
    expect(m.view.frame()).toContain("[2/3 todos]");
    uninstall();
  });

  it("hides the todo pill while todos are disabled and follows the setting", async () => {
    const m = await mount(true);
    const uninstall = todos.install({ ...m });
    m.client.switchSession("s1");
    m.emit(plan(1));
    await m.settle();
    expect(m.view.frame()).toContain("[1/3 todos]");
    m.config.set(configWith({ layout: { dockPills: true }, todos: { enabled: false } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("todos]");
    m.config.set(configWith({ layout: { dockPills: true }, todos: { enabled: true } }));
    await m.settle();
    expect(m.view.frame()).toContain("[1/3 todos]");
    uninstall();
  });
});
