import { afterEach, describe, expect, it } from "vitest";
import { hubRows, inboxEntries } from "../../../../../apps/sypi/src/features/subagents/hub.ts";
import { agent, mount, unmount } from "./harness.tsx";

afterEach(unmount);

const family = [
  agent({ id: "a", name: "Lead", parentId: "root" }),
  agent({ id: "b", name: "Reviewer", parentId: "a", state: "completed" }),
  agent({ id: "c", name: "Planner", parentId: "root" }),
  agent({ id: "d", name: "Checker", parentId: "b" }),
];

describe("hubRows", () => {
  it("puts each helper under the agent that started it, deepest last", () => {
    const rows = hubRows(family, "", true);
    expect(rows.map((row) => [row.agent.id, row.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["d", 2],
      ["c", 0],
    ]);
    expect(hubRows(family, "", false).map((row) => row.depth)).toEqual([0, 0, 0, 0]);
  });

  it("keeps the agents above a match so it still reads as part of its tree", () => {
    const rows = hubRows(family, "check", true);
    expect(rows.map((row) => row.agent.id)).toEqual(["a", "b", "d"]);
    expect(hubRows(family, "completed", false).map((row) => row.agent.id)).toEqual(["b"]);
  });

  it("never loops on a parent cycle", () => {
    const cycle = [agent({ id: "x", parentId: "y" }), agent({ id: "y", parentId: "x" })];
    expect(hubRows(cycle, "", true).length).toBeLessThanOrEqual(2);
  });
});

const full = (from: number) =>
  Array.from({ length: 32 }, (_, i) => `[${i + 1}] from Lead: m${i + from}\n`).join("\n");

describe("inboxEntries", () => {
  it("lists the messages without their position numbers", () => {
    expect(inboxEntries("[1] from Lead: hi\n\n[2] from Planner: done")).toEqual([
      "Lead: hi",
      "Planner: done",
    ]);
    expect(inboxEntries("@agents/inbox: no messages")).toEqual([]);
  });
});

describe("the agents list as a hub", () => {
  it("indents helpers, filters, and counts unread inbox messages until the list closes", async () => {
    let inbox = "[1] from Lead: a\n[2] from Lead: b\n";
    const t = await mount({}, undefined, {
      readAddress: () => Promise.resolve({ ok: true, text: inbox }),
    });
    await t.set(...family);
    await t.subagents.refreshInbox();
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("2 unread");
    // The helper's row starts right of its lead's. The dock behind the hub lists the agents too, so read the hub's own (lowest) rows.
    const nameAt = (name: string): number =>
      t
        .frame()
        .split("\n")
        .findLast((row) => row.includes(` ${name}`))
        ?.search(new RegExp(`\\S\\s+${name}`, "u")) ?? -1;
    expect(nameAt("Lead")).toBeGreaterThan(0);
    expect(nameAt("Reviewer")).toBeGreaterThan(nameAt("Lead"));
    t.subagents.hideList();
    await t.settle();
    inbox += "[3] from Planner: c\n";
    await t.subagents.refreshInbox();
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("1 unread");
    t.subagents.hideList();
    // A full inbox: the runtime drops its oldest, so the number of entries stays at 32.
    inbox = full(3);
    await t.subagents.refreshInbox();
    t.subagents.hideList();
    inbox = full(4);
    await t.subagents.refreshInbox();
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("1 unread");
  });

  it("steers a running agent through the main agent, and only a running one", async () => {
    const sent: string[] = [];
    const t = await mount({}, undefined, { sent });
    await t.set(...family);
    t.subagents.open("a", false);
    await t.settle();
    const box = t.view.getByRole("textbox", { name: "Steer" });
    await t.view.user.type(box, "use the cache");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("@agents/a");
    expect(sent[0]).toContain("use the cache");
    t.subagents.open("b", false); // completed
    await t.settle();
    expect(t.view.queryByRole("textbox", { name: "Steer" })).toBeNull();
  });

  it("with directSteer, sends the person's words to that agent itself and not through the main agent", async () => {
    const sent: string[] = [];
    const t = await mount({ subagents: { directSteer: true } }, undefined, { sent });
    await t.set(...family);
    t.subagents.open("a", false);
    await t.settle();
    const box = t.view.getByRole("textbox", { name: "Steer (to this agent)" });
    await t.view.user.type(box, "use the cache");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.calls).toEqual([["client.child.steer", "a"]]);
    expect(t.steered).toEqual(["use the cache"]);
    expect(sent).toEqual([]);
  });

  it("shows the runtime's refusal of a direct steer in the box", async () => {
    const t = await mount({ subagents: { directSteer: true } });
    await t.set(...family);
    t.failWith("that agent has finished; Revive it to send a message");
    t.subagents.open("a", false);
    await t.settle();
    await t.view.user.type(t.view.getByRole("textbox", { name: "Steer (to this agent)" }), "hi");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.frame()).toContain("Revive it to send a message");
  });
});
