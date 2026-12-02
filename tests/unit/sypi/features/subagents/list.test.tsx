import { afterEach, describe, expect, it } from "vitest";
import { NOW, agent, mount, said, unmount } from "./harness.tsx";

afterEach(unmount);

const two = [
  agent({ transcript: [said("m1", "Found two issues")] }),
  agent({ id: "run-2", name: "Planner", intent: "Drafting" }),
];

describe("the agents list", () => {
  it("opens from the action with several agents, shows each with its state and activity", async () => {
    const t = await mount();
    // With none, the list opens and says so; it does not refuse.
    expect((await t.actions.run("agents.open")).ok).toBe(true);
    await t.settle();
    expect(t.frame()).toContain("No agents yet.");
    t.subagents.hideList();
    await t.set(...two);
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.subagents.ui.get().list).toBe(true);
    for (const text of ["Reviewer", "Planner", "Drafting", "1m05s"]) {
      expect(t.frame()).toContain(text);
    }
  });

  it("shows each agent's outcome and tokens, and the transcript header its cost", async () => {
    const t = await mount();
    const usage = {
      inputTokens: 12_300,
      outputTokens: 1_200,
      cachedInputTokens: 0,
      costMicroUsd: 40_000,
    };
    await t.set(
      agent({ state: "completed", endedAt: NOW - 1000, usage }),
      agent({ id: "run-2", name: "Planner", state: "failed", endedAt: NOW - 1000 }),
    );
    await t.actions.run("agents.open");
    await t.settle();
    for (const text of ["done", "failed", "13,500 tokens", "$0.04"]) {
      expect(t.frame()).toContain(text);
    }
    t.subagents.open("run-1", true);
    await t.settle();
    expect(t.frame()).toContain("12,300 in \u00b7 1,200 out \u00b7 $0.04\n");
  });

  it("opens one agent's transcript and returns to the list on close", async () => {
    const t = await mount();
    await t.set(...two);
    await t.actions.run("agents.open");
    await t.settle();
    t.subagents.open("run-1", true); // what a press on a list row does
    await t.settle();
    expect(t.subagents.ui.get()).toMatchObject({ open: "run-1", list: false });
    expect(t.frame()).toContain("Found two issues");
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.subagents.ui.get()).toMatchObject({ open: undefined, list: true });
  });

  it("stops only the agent whose stop icon is pressed", async () => {
    const t = await mount();
    await t.set(...two);
    await t.actions.run("agents.open");
    await t.settle();
    // The sheet rises in; a press during the motion can miss the icon.
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Stop Planner" }));
    await t.settle();
    expect(t.calls).toEqual([["client.child.stop", "run-2"]]);
  });

  it("is reachable from the tray's All agents button, shown only with several agents", async () => {
    const t = await mount();
    await t.set(two[0] ?? agent());
    expect(t.frame()).not.toContain("All agents");
    await t.set(...two);
    await t.view.user.press(t.view.getByRole("button", { name: "All agents" }));
    await t.settle();
    expect(t.subagents.ui.get().list).toBe(true);
  });

  it("opens the single agent directly when there is only one", async () => {
    const t = await mount();
    await t.set(two[0] ?? agent());
    await t.actions.run("agents.open");
    expect(t.subagents.ui.get()).toMatchObject({ open: "run-1", list: false });
  });
});
