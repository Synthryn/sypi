import { afterEach, describe, expect, it, vi } from "vitest";
import { keyBindings } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { configWith } from "../testing.tsx";
import { agent, childStatus, mount, NOW, readCall, said, unmount } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(unmount);

describe("agents tray", () => {
  it("is hidden with no agents and lists name, model, running time and intent as they change", async () => {
    const t = await mount();
    expect(t.frame()).not.toContain("Agents");
    // With nothing to list the tray takes no sidebar room, so an idle right sidebar stays closed.
    expect(t.slots.resolve("sidebar.right")).toHaveLength(0);
    await t.set(
      agent(),
      agent({ id: "run-2", name: "Planner", model: "big-model", intent: "Drafting" }),
    );
    expect(t.slots.resolve("sidebar.right")).toHaveLength(1);
    for (const text of [
      "Agents",
      "Reviewer",
      "fast-model",
      "1m05s",
      "Reading the diff",
      "Planner",
      "big-model",
    ]) {
      expect(t.frame()).toContain(text);
    }
    expect(t.frame()).toMatch(/\u25c6\s+Reviewer/u);
    await t.set(
      agent({ state: "completed", endedAt: NOW - 5_000, intent: undefined }),
      agent({ id: "run-2", name: "Planner", intent: "Now writing" }),
    );
    expect(t.frame()).toMatch(/\u25cf\s+Reviewer/u);
    expect(t.frame()).toContain("1m00s");
    expect(t.frame()).toContain("Now writing");
    expect(t.frame()).not.toContain("Reading the diff");
  });

  it("drops finished agents after the configured time and lists at most maxRows", async () => {
    const t = await mount({ subagents: { hideFinishedSeconds: 60, maxRows: 2 } });
    const old = agent({ state: "completed", endedAt: NOW - 120_000 });
    await t.set(
      old,
      agent({ id: "run-2", name: "Second" }),
      agent({ id: "run-3", name: "Third" }),
      agent({ id: "run-4", name: "Fourth" }),
    );
    expect(t.frame()).not.toContain("Reviewer");
    expect(t.frame()).toContain("Third");
    expect(t.frame()).not.toContain("Fourth");
    expect(t.frame()).toContain("+1");
    t.config.set(configWith({ subagents: { hideFinishedSeconds: 0, maxRows: 9 } }));
    await t.settle();
    expect(t.frame()).toContain("Reviewer");
    expect(t.frame()).toContain("Fourth");
  });

  it("glyphs, title and which facts show come from settings", async () => {
    const t = await mount({ subagents: { glyphRunning: "RUN", title: "Helpers" } });
    await t.set(agent());
    expect(t.frame()).toContain("Helpers");
    expect(t.frame()).toMatch(/RUN\s+Reviewer/u);
    t.config.set(
      configWith({ subagents: { showModel: false, showIntent: false, showElapsed: false } }),
    );
    await t.settle();
    for (const text of ["fast-model", "Reading the diff", "1m05s"]) {
      expect(t.frame()).not.toContain(text);
    }
    t.config.set(configWith({ subagents: { enabled: false } }));
    await t.settle();
    expect(t.frame()).not.toContain("Reviewer");
  });

  it("tags an agent that works in its own worktree, with the label from settings", async () => {
    const t = await mount();
    await t.set(agent({ isolated: true }), agent({ id: "run-2", name: "Planner" }));
    expect(t.frame()).toContain("Reviewer worktree");
    expect(t.frame()).not.toContain("Planner worktree");
    t.config.set(configWith({ subagents: { isolatedLabel: "own branch" } }));
    await t.settle();
    expect(t.frame()).toContain("Reviewer own branch");
    t.config.set(configWith({ subagents: { isolatedLabel: "" } }));
    await t.settle();
    expect(t.frame()).not.toContain("own branch");
  });

  it("the status segment counts active agents and follows its format setting", async () => {
    const t = await mount();
    expect(t.frame()).not.toContain("agents ");
    await t.set(agent(), agent({ id: "run-2", state: "completed", endedAt: NOW - 1_000 }));
    expect(t.frame()).toContain("agents 1/2");
    t.config.set(configWith({ subagents: { segmentFormat: "{active} busy of {total}" } }));
    await t.settle();
    expect(t.frame()).toContain("1 busy of 2");
  });
});

describe("live agent view", () => {
  it("opens from the tray with its own transcript and tool cards, follows new output and closes", async () => {
    const t = await mount();
    await t.set(
      agent({ transcript: [said("m1", "Found two issues"), readCall("t1", "src/a.ts")] }),
    );
    expect(t.frame()).not.toContain("Found two issues");
    await t.view.user.press(t.view.getByText(/Reviewer/u));
    await t.settle();
    expect(t.frame()).toContain("Agent Reviewer");
    expect(t.frame()).toContain("Found two issues");
    expect(t.frame()).toContain("src/a.ts");
    await t.set(
      agent({
        transcript: [
          said("m1", "Found two issues in total"),
          readCall("t1", "src/a.ts"),
          said("m2", "Second pass done"),
        ],
      }),
    );
    expect(t.frame()).toContain("Found two issues in total");
    expect(t.frame()).toContain("Second pass done");
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.frame()).not.toContain("Agent Reviewer");
    expect(t.frame()).not.toContain("Second pass done");
  });

  it("opens by name through the action, refuses an unknown one and closes when the agent goes away", async () => {
    const t = await mount();
    await t.set(agent({ transcript: [said("m1", "hello")] }));
    expect((await t.actions.run("agents.open", "nobody")).ok).toBe(false);
    expect((await t.actions.run("agents.open", "reviewer")).ok).toBe(true);
    await t.settle();
    expect(t.frame()).toContain("Agent Reviewer");
    await t.set();
    expect(t.frame()).not.toContain("Agent Reviewer");
    expect(t.subagents.ui.get().open).toBeUndefined();
  });

  it("shows the empty text while the agent has produced nothing", async () => {
    const t = await mount({ subagents: { emptyView: "Quiet so far." } });
    await t.set(agent());
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("Quiet so far.");
  });
});

describe("stopping one agent", () => {
  it("asks the runtime to stop only the open agent and shows a refusal", async () => {
    const t = await mount();
    await t.set(agent(), agent({ id: "run-2", name: "Planner" }));
    await t.actions.run("agents.open", "Planner");
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Stop" }));
    await t.settle();
    expect(t.calls).toEqual([["client.child.stop", "run-2"]]);
    t.failWith("that subagent is not running");
    await t.view.user.press(t.view.getByRole("button", { name: "Stop" }));
    await t.settle();
    expect(t.frame()).toContain("that subagent is not running");
    expect(t.calls.map(([, id]) => id)).toEqual(["run-2", "run-2"]);
  });

  it("has a key of its own that the keymap can rebind, so no pointer is needed", () => {
    const config = configWith({});
    const chordOf = (keymap: Record<string, { keys: string[] }>) =>
      keyBindings(config, { keymap, commands: {} }).find((binding) => binding.id === "agents.stop")
        ?.keys;
    expect(chordOf({})).toEqual(["alt+x"]);
    expect(chordOf({ "agents.stop": { keys: ["ctrl+alt+x"] } })).toEqual(["ctrl+alt+x"]);
  });

  it("offers no stop for a finished agent", async () => {
    const t = await mount();
    await t.set(agent({ state: "completed", endedAt: NOW - 1_000 }));
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("Agent Reviewer");
    expect(t.frame()).not.toContain("Stop");
    expect((await t.actions.run("agents.stop")).ok).toBe(false);
    expect(t.calls).toEqual([]);
  });
});

describe("model fallback in the view", () => {
  const fell = agent({
    model: "alt-model",
    served: {
      model: "alt-model",
      fellBackFrom: [{ model: "main-model", reason: "rate-limit" }],
    },
  });

  it("names the model that served and why the earlier ones were passed over", async () => {
    const t = await mount();
    await t.set(fell);
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("served by alt-model");
    expect(t.frame()).toContain("fell back from main-model (rate limited)");
  });

  it("the words come from settings", async () => {
    const t = await mount({ subagents: { reasonRateLimit: "throttled", fellBack: "skipped" } });
    await t.set(fell);
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("skipped main-model (throttled)");
  });
});

describe("streaming from the runtime", () => {
  it("the open view shows the running child's entries and tool cards as the runtime reports them", async () => {
    let entries = [said("m1", "Looking at the diff"), readCall("t1", "src/a.ts")];
    const t = await mount({}, async () => entries);
    t.source.follow([childStatus("run-1", { intent: "Reading src/a.ts" })], NOW);
    await flush();
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("Looking at the diff");
    expect(t.frame()).toContain("src/a.ts");
    expect(t.frame()).toContain("Reading src/a.ts");
    entries = [...entries, said("m2", "Two issues found")];
    t.source.follow([childStatus("run-1")], NOW + 1_000);
    await flush();
    await t.settle();
    expect(t.frame()).toContain("Two issues found");
  });
});

describe("a finished agent's view", () => {
  it("shows the final message when the runtime reports the latest one under the same entry", async () => {
    let entries = [said("assistant-1", "Looking for the greeting in src/.")];
    const t = await mount({}, async () => entries);
    t.source.follow([childStatus("run-1")], NOW);
    await flush();
    await t.actions.run("agents.open");
    await t.settle();
    expect(t.frame()).toContain("Looking for the greeting");
    entries = [said("assistant-1", "Found it in src/app.ts; two callers.")];
    t.source.follow(
      [childStatus("run-1", { lifecycle: "terminal", outcome: "completed" })],
      NOW + 1_000,
    );
    await flush();
    await t.settle();
    expect(t.frame()).toContain("Found it in src/app.ts; two callers.");
    expect(t.frame()).not.toContain("Looking for the greeting");
  });
});

describe("the agents segment's own clock", () => {
  it("drops a finished agent once the hide seconds pass, with no other redraw", async () => {
    const t = await mount({ subagents: { hideFinishedSeconds: 60 } });
    await t.set(agent({ state: "completed", endedAt: NOW - 59_700 }));
    expect(t.frame()).toContain("agents 0/1");
    // The Date clock moves past the window; only the feature's timer can redraw the segment.
    vi.setSystemTime(NOW + 1_000);
    await eventually(() => expect(t.frame()).not.toContain("agents 0/1"));
    expect(t.frame()).not.toContain("Reviewer");
  });
});
