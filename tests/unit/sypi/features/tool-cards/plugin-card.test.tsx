import { afterEach, describe, expect, it } from "vitest";
import { batches, liveAgents } from "../../../../../apps/sypi/src/features/subagents/live.ts";
import { pluginNames } from "../../../../../apps/sypi/src/features/tool-cards/plugin-names.ts";
import { configWith } from "../testing.tsx";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";

afterEach(async () => {
  await unmountCards();
  liveAgents.set([]);
  batches.clear();
});

const LIMITS = '{"providerRequests":2,"active":2}';
const GUIDANCE = "One level; parent joins; Stop cascades; no automatic resume.";
const call = {
  id: "p1",
  name: "plugin",
  input: "subagents \u00b7 Scout: completed",
  output: `Scout: completed; Effective limits: ${LIMITS}. ${GUIDANCE}\nScouting done.`,
  ok: true,
};
const parallel = {
  id: "p2",
  name: "plugin",
  input: `subagents \u00b7 Starting 3 subagents. Effective limits: ${LIMITS}. ${GUIDANCE}`,
  output: `Delegated 3 tasks, up to 2 at once. Effective limits: ${LIMITS}. ${GUIDANCE}\nAll done.`,
  ok: true,
};

describe("a package's saved tool card", () => {
  it("is named after the package and opens to the text without bookkeeping or raw JSON", async () => {
    const m = await mount([call]);
    expect(rowWith(m.view.frame(), "Subagents")).toContain("Scout: completed");
    expect(m.view.frame()).not.toContain("tool plugin");
    await toggle(m, /Subagents/u);
    const frame = m.view.frame();
    expect(frame).toContain("Scouting done.");
    expect(frame).not.toContain("Effective limits");
    expect(frame).not.toContain("providerRequests");
  });

  it("says how many agents run together and keeps the limits behind a details button", async () => {
    const m = await mount([parallel]);
    expect(rowWith(m.view.frame(), "Subagents")).toContain("Running 3 agents in parallel");
    expect(m.view.frame()).not.toContain("Effective limits");
    await toggle(m, /Subagents/u);
    await toggle(m, /Details/u);
    expect(m.view.frame()).toContain("Effective limits: provider requests 2, active 2.");
    expect(m.view.frame()).toContain("One level; parent joins");
  });

  it("takes its title from the settings when it is not named after the package", async () => {
    const m = await mount([call], { tools: { pluginNamed: false, titlePlugin: "Package" } });
    expect(rowWith(m.view.frame(), "Package")).toContain("subagents");
    m.config.set(configWith({ tools: { pluginNamed: false, titlePlugin: "Extension" } }));
    await m.settle();
    expect(rowWith(m.view.frame(), "Extension")).toContain("subagents");
  });
});

describe("a plugin tool call that did not complete", () => {
  const failed = {
    id: "f1",
    name: "ssh-hosts.ssh.exec",
    input: JSON.stringify({ host: "web", command: "uptime" }),
    output: "Cannot run ssh: spawn ssh ENOENT",
    ok: false,
  };

  it("is a card named after the tool with the failure mark and its reason, not a bare tool card", async () => {
    const m = await mount([failed]);
    const row = rowWith(m.view.frame(), "ssh-hosts.ssh.exec");
    expect(row).toContain("\u2717");
    expect(m.view.frame()).not.toContain("tool-");
    expect(m.view.frame()).toContain("Cannot run ssh: spawn ssh ENOENT");
    await toggle(m, /ssh-hosts\.ssh\.exec/u);
    expect(m.view.frame()).not.toContain("Cannot run ssh: spawn ssh ENOENT");
  });

  it("names what the call is about in its header and shows the arguments once, while it is open", async () => {
    const m = await mount([failed]);
    const row = rowWith(m.view.frame(), "ssh-hosts.ssh.exec");
    expect(row).toContain("uptime");
    expect(row).not.toContain("{");
    expect(m.view.frame().split('"command"')).toHaveLength(2);
    await toggle(m, /ssh-hosts\.ssh\.exec/u);
    expect(m.view.frame()).not.toContain('"command"');
    m.config.set(configWith({ tools: { summaryKeys: "host" } }));
    await m.settle();
    expect(rowWith(m.view.frame(), "ssh-hosts.ssh.exec")).toContain("web");
  });

  it("says the outcome is unknown, with the reason, when the call may have run", async () => {
    const m = await mount([{ ...failed, id: "u1", output: "pipe closed mid-call", unknown: true }]);
    expect(rowWith(m.view.frame(), "ssh-hosts.ssh.exec")).toContain("\u25B2");
    await toggle(m, /ssh-hosts\.ssh\.exec/u);
    expect(m.view.frame()).toContain("pipe closed mid-call");
  });
});

const child = (id: string, name: string) => ({
  id,
  name,
  model: "m",
  state: "running" as const,
  startedAt: Date.now() - 5_000,
  endedAt: undefined,
  intent: `${name} working`,
  served: undefined,
  transcript: [],
});

describe("a running parallel task card", () => {
  it("lists its live children under the heading", async () => {
    liveAgents.set([child("a", "Scout"), child("b", "Planner"), child("c", "Reviewer")]);
    const running = { id: "r1", name: "plugin", input: "subagents \u00b7 Starting 3 subagents." };
    const m = await mount([running]);
    m.actions.provide({ id: "agents.open", title: "Agents", run: () => ({ ok: true }) });
    await m.settle();
    for (const text of ["Scout working", "Planner working", "Reviewer working"]) {
      expect(m.view.frame()).toContain(text);
    }
  });

  it("keeps one clickable row per child with its outcome once the card settled", async () => {
    liveAgents.set([child("a", "Scout"), child("b", "Planner")]);
    batches.set("p2", ["a", "b"]);
    liveAgents.set([
      { ...child("a", "Scout"), state: "completed", endedAt: Date.now() },
      { ...child("b", "Planner"), state: "failed", endedAt: Date.now() },
    ]);
    const m = await mount([parallel]);
    m.actions.provide({ id: "agents.open", title: "Agents", run: () => ({ ok: true }) });
    await m.settle();
    for (const text of ["Scout", "Planner", "done", "failed"]) {
      expect(m.view.frame()).toContain(text);
    }
  });

  it("finds the rows of a settled card never seen running from the names in its result", async () => {
    const done = (id: string, name: string) => ({
      ...child(id, name),
      state: "completed" as const,
    });
    liveAgents.set([done("a", "Scout"), done("b", "Planner")]);
    const settled = {
      ...parallel,
      id: "p3",
      output:
        "Delegated 2 tasks, up to 2 at once.\n[1/2 Scout: completed]\nx\n[2/2 Planner: completed]\ny",
    };
    const m = await mount([settled]);
    m.actions.provide({ id: "agents.open", title: "Agents", run: () => ({ ok: true }) });
    await m.settle();
    expect(m.view.frame()).toContain("Scout");
    expect(m.view.frame()).toContain("Planner");
  });
});

describe("a call that never ran", () => {
  const denied = {
    id: "r1",
    name: "read",
    input: "Denied \u00b7 Read a.txt",
    output: "You denied this request, so it did not run.",
    ok: false,
    refused: true as const,
  };
  const guarded = {
    id: "r2",
    name: "command",
    input: "lint-guard \u00b7 Refused: Run npm publish",
    output: "Publishing is blocked in this workspace.",
    ok: false,
    refused: true as const,
  };

  it("draws as the refusal card that says who stopped it, whatever tool it named", async () => {
    const m = await mount([denied, guarded]);
    const frame = m.view.frame();
    expect(rowWith(frame, "Denied")).toContain("Read a.txt");
    expect(rowWith(frame, "Lint guard")).toContain("Refused: Run npm publish");
    expect(frame).toContain("You denied this request, so it did not run.");
    expect(frame).not.toContain("read Denied");
    expect(frame).not.toContain("$ lint-guard");
  });
});

describe("a parallel card with tasks waiting", () => {
  it("names each task in its row and lists the ones not started yet", async () => {
    pluginNames.set({ subagents: { name: "Subagents", tools: {} } });
    // An older card's child must not stand in for a task of this one.
    liveAgents.set([
      { ...child("old", "Scout"), task: "Something else" },
      { ...child("a", "Scout"), task: "Find the greeting" },
    ]);
    const running = {
      id: "w1",
      name: "subagents.delegate",
      input: JSON.stringify({
        tasks: [
          { role: "scout", task: "Find the greeting\nand every caller" },
          { role: "scout", task: "Count the tests" },
          { role: "planner", task: "Plan the rename" },
        ],
      }),
    };
    const m = await mount([running]);
    m.actions.provide({ id: "agents.open", title: "Agents", run: () => ({ ok: true }) });
    await m.settle();
    const frame = m.view.frame();
    for (const text of [
      "1 running, 2 waiting",
      "Find the greeting",
      "Count the tests",
      "Plan the rename",
    ])
      expect(frame).toContain(text);
    expect(frame).not.toContain("Something else");
    pluginNames.set({});
  });
});
