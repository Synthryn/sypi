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
    // The line ends with the cost: the card is a fill, so no cap marks its right edge.
    expect(t.frame()).toMatch(/12,300 in \u00b7 1,200 out \u00b7 \$0\.04\s*\n/u);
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

  it("offers Revive on a stopped or failed agent only, asks the runtime to revive it, and shows a refusal", async () => {
    const t = await mount();
    const agents = [
      agent({ id: "run-1", name: "Reviewer", state: "stopped", endedAt: NOW - 1000 }),
      agent({ id: "run-2", name: "Planner", state: "running" }),
      agent({ id: "run-3", name: "Checker", state: "completed", endedAt: NOW - 1000 }),
    ];
    await t.set(...agents);
    await t.actions.run("agents.open");
    await t.settle();
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    await t.settle();
    expect(t.view.queryByRole("button", { name: "Revive Planner" })).toBeNull();
    expect(t.view.queryByRole("button", { name: "Revive Checker" })).toBeNull();
    t.failWith("reviving agents is off (subagents.revive)");
    await t.view.user.press(t.view.getByRole("button", { name: "Revive Reviewer" }));
    await t.settle();
    expect(t.calls).toEqual([["client.child.revive", "run-1"]]);
    expect(t.subagents.ui.get().failure).toBe("reviving agents is off (subagents.revive)");
    expect((await t.subagents.revive("run-2")).ok).toBe(false);
    expect(t.calls).toHaveLength(1);
  });

  it("hides Revive when subagents.revive is off", async () => {
    const t = await mount({ subagents: { revive: false } });
    await t.set(
      agent({ state: "stopped", endedAt: NOW - 1000 }),
      agent({ id: "run-2", name: "Planner" }),
    );
    await t.actions.run("agents.open");
    await t.settle();
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    await t.settle();
    expect(t.view.queryByRole("button", { name: "Revive Reviewer" })).toBeNull();
    expect(t.view.getByRole("button", { name: "Stop Planner" })).toBeTruthy();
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
