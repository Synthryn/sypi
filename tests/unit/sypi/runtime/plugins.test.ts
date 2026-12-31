import { describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../packages/protocol/src/public-session-nodes.ts";
import {
  IDENTITY,
  fakeRuntime,
  goalPanelText,
  open,
  type Memory,
} from "../testing/plugin-runtime.ts";
import { parseMemoryPanel } from "../../../../apps/sypi/src/runtime/memory-panel.ts";
import { parseGoalPanel } from "../../../../apps/sypi/src/runtime/plugins.ts";
import { eventually } from "../../../helpers/eventually.ts";

describe("goal through the goal package", () => {
  it("has no state and refuses its commands while the package is not installed", async () => {
    const surface = await open(fakeRuntime({}));
    expect(await surface.goal?.state()).toBeUndefined();
    expect(await surface.goal?.start("x")).toEqual({
      ok: false,
      reason: expect.stringContaining("no installed package fills"),
    });
  });

  it("follows the package's panel and resumes and stops through its command", async () => {
    const runtime = fakeRuntime({ goal: true });
    const surface = await open(runtime);
    const goal = surface.goal;
    if (goal === undefined) throw new Error("goal expected");
    let changes = 0;
    goal.onChanged(() => changes++);
    expect(await goal.state()).toBeUndefined();
    expect(await goal.start("Ship the release")).toEqual({ ok: true });
    await Promise.resolve();
    expect(await goal.state()).toMatchObject({
      objective: "Ship the release",
      status: "active",
      step: 0,
      note: "working",
      tokensUsed: 0,
    });
    expect(changes).toBeGreaterThan(0);
    await goal.pause();
    await Promise.resolve();
    expect((await goal.state())?.status).toBe("paused");
    await goal.resume();
    await Promise.resolve();
    expect((await goal.state())?.status).toBe("active");
    expect(runtime.invoked.map((call) => call.arguments)).toEqual([
      { text: "status" },
      { text: "Ship the release" },
      { text: "pause" },
      { text: "resume" },
    ]);
  });

  it("hands back the person's answer to a request to keep working, for a start and a resume", async () => {
    const runtime = fakeRuntime({ goal: true });
    const surface = await open(runtime);
    runtime.decide("denied");
    expect(await surface.goal?.start("Ship")).toEqual({ ok: true, continuation: "denied" });
    expect(await surface.goal?.pause()).toEqual({ ok: true });
    runtime.decide("armed");
    expect(await surface.goal?.resume()).toEqual({ ok: true, continuation: "armed" });
  });

  it("refuses a command read at a stale revision and works again after the registry update", async () => {
    const runtime = fakeRuntime({ goal: true });
    const surface = await open(runtime);
    runtime.setGoal("Ship", "paused", 2);
    runtime.moveRegistry();
    const refused = await surface.goal?.resume();
    expect(refused).toEqual({ ok: false, reason: expect.stringContaining("revision-conflict") });
    expect(runtime.invoked).toHaveLength(0);
    runtime.announce();
    expect(await surface.goal?.resume()).toEqual({ ok: true });
    expect(runtime.invoked).toHaveLength(1);
  });

  it("reads a settings change it was not told about and works on the next command", async () => {
    const runtime = fakeRuntime({ goal: true });
    const surface = await open(runtime);
    runtime.setGoal("Ship", "paused", 2);
    runtime.moveConfig();
    const refused = await surface.goal?.resume();
    expect(refused).toEqual({
      ok: false,
      reason: expect.stringContaining("Run the command again"),
    });
    expect(runtime.invoked).toHaveLength(0);
    await eventually(async () => expect(await surface.goal?.resume()).toEqual({ ok: true }));
    expect(runtime.invoked).toHaveLength(1);
  });

  it("keeps the panel's cost line for the goal card", () => {
    const panel = goalPanelText("Ship it", "active", 1, { used: 10, budget: 100, elapsed: 1 });
    const cost = "$0.5000, about $5.00 for the budget";
    expect(parseGoalPanel(`${panel}\nCost: ${cost}`)?.cost).toBe(cost);
  });

  it("reads status, spend, budget and time back from the panel text", () => {
    expect(
      parseGoalPanel(
        goalPanelText("line one\nline two", "limited", 3, {
          used: 1200,
          budget: 5000,
          elapsed: 90,
          note: "half done",
        }),
      ),
    ).toEqual({
      objective: "line one line two",
      status: "limited",
      step: 3,
      note: "half done",
      tokensUsed: 1200,
      tokenBudget: 5000,
      elapsedSeconds: 90,
    });
    expect(parseGoalPanel(goalPanelText("x", "complete", 0))).toMatchObject({
      status: "complete",
      tokensUsed: 0,
    });
    expect(parseGoalPanel(goalPanelText("x", "complete", 0))).not.toHaveProperty("tokenBudget");
    expect(parseGoalPanel("")).toBeUndefined();
    expect(parseGoalPanel("something else")).toBeUndefined();
  });
});

describe("opening a session", () => {
  it("moves the views' epoch when a session's snapshot lands, not for later changes", async () => {
    const runtime = fakeRuntime({ memory: true });
    const surface = await open(runtime);
    const first = surface.views.epoch();
    runtime.announce();
    runtime.setMemories([]);
    expect(surface.views.epoch()).toBe(first);
    await surface.follow(IDENTITY);
    expect(surface.views.epoch()).toBe(first + 1);
    runtime.announce();
    expect(surface.views.epoch()).toBe(first + 1);
  });

  // A probe publishes the goal panel, which moves the registry; probing again on every re-read of
  // the same session made each client re-read every package's contributions without end.
  it("probes for a saved goal once per session, not again when the session is re-read", async () => {
    const runtime = fakeRuntime({ goal: true });
    const surface = await open(runtime);
    expect(await surface.goal?.state()).toBeUndefined();
    runtime.repair();
    await eventually(() => expect(runtime.subscriptions()).toBe(2));
    expect(await surface.goal?.state()).toBeUndefined();
    await surface.follow({ ...IDENTITY, sessionId: "other" });
    expect(await surface.goal?.state()).toBeUndefined();
    expect(runtime.invoked.map((call) => call.arguments)).toEqual([
      { text: "status" },
      { text: "status" },
    ]);
  });
});

describe("memory through the memory package", () => {
  it("says so when the package is not installed", async () => {
    const surface = await open(fakeRuntime({}));
    expect(await surface.memory.list()).toEqual({
      ok: false,
      missing: true,
      reason: expect.stringContaining("no memory package"),
    });
  });

  it("lists with provenance, updates and forgets, reading each change back", async () => {
    const runtime = fakeRuntime({ memory: true });
    const { memory } = await open(runtime);
    expect(await memory.list()).toEqual({
      ok: true,
      items: [{ id: "tea", text: "likes green tea", source: "chat", learnedAt: 60000 }],
    });
    expect(await memory.update("tea", "likes oolong")).toEqual({ ok: true });
    expect(await memory.list()).toMatchObject({ items: [{ id: "tea", text: "likes oolong" }] });
    expect(await memory.forget("tea")).toEqual({ ok: true });
    expect(await memory.list()).toEqual({ ok: true, items: [] });
    expect(runtime.invoked.map((call) => call.arguments)).toEqual([
      null,
      { id: "tea", text: "likes oolong" },
      null,
      null,
      { text: "tea" },
      null,
      null,
    ]);
  });

  it("lists 40 memories across panel pages, none dropped or repeated", async () => {
    const runtime = fakeRuntime({ memory: true });
    const many: Memory[] = Array.from({ length: 40 }, (_, index) => ({
      id: `m${String(index).padStart(2, "0")}`,
      text: `fact ${index}`,
      source: "chat",
      writtenAt: index,
    }));
    runtime.setMemories(many);
    const { memory } = await open(runtime);
    const listing = await memory.list();
    expect(listing.ok && listing.items.map((item) => item.id)).toEqual(many.map((m) => m.id));
    expect(runtime.invoked.map((call) => call.arguments)).toEqual([null, { after: "m29" }]);
  });

  it("reads the pending reflection and approves or discards it, reading each change back", async () => {
    const runtime = fakeRuntime({ memory: true });
    const summary = { id: "summary-tea", text: "likes tea", sources: ["tea", "coffee"] };
    runtime.propose(summary);
    const { memory } = await open(runtime);
    expect(await memory.list()).toMatchObject({ ok: true, pending: summary });
    // Another proposal took the place of the one that was shown.
    expect(await memory.approveReflection("summary-coffee")).toMatchObject({ ok: false });
    expect(await memory.list()).toMatchObject({ items: [{ id: "tea" }], pending: summary });
    expect(await memory.approveReflection("summary-tea")).toEqual({ ok: true });
    const approved = await memory.list();
    expect(approved).toMatchObject({ ok: true, items: [{ id: "tea" }, { id: "summary-tea" }] });
    expect(approved.ok && approved.pending).toBeUndefined();
    runtime.propose(summary);
    expect(await memory.discardReflection()).toEqual({ ok: true });
    expect(await memory.list()).toMatchObject({ items: [{ id: "tea" }, { id: "summary-tea" }] });
  });

  it("reports an update the package did not apply", async () => {
    const { memory } = await open(fakeRuntime({ memory: true }));
    expect(await memory.update("missing", "x")).toEqual({
      ok: false,
      reason: "the memory package did not change that memory",
    });
  });

  it("refuses a stale registration instead of working around it", async () => {
    const runtime = fakeRuntime({ memory: true });
    const { memory } = await open(runtime);
    runtime.moveRegistry();
    expect(await memory.forget("tea")).toEqual({
      ok: false,
      reason: expect.stringContaining("revision-conflict"),
    });
    expect(runtime.invoked).toHaveLength(0);
  });

  it("parses a record whose id contains a colon and has no readable provenance", () => {
    const root: PublicClientNode = {
      kind: "group",
      nodeId: "memory",
      label: "m",
      children: [
        {
          kind: "group",
          nodeId: "record-0",
          label: "a: b",
          children: [
            { kind: "text", nodeId: "record-0-text", text: "t" },
            { kind: "text", nodeId: "record-0-source", text: "Source (package-supplied): s" },
            { kind: "text", nodeId: "record-0-by", text: "Written by: someone" },
          ],
        },
      ],
    };
    expect(parseMemoryPanel(root)).toEqual([{ id: "a: b", text: "t", source: "s" }]);
  });

  it("reads the saved time from the list panel and never invents a place", () => {
    const root: PublicClientNode = {
      kind: "group",
      nodeId: "memory",
      label: "m",
      children: [
        {
          kind: "group",
          nodeId: "record-0",
          label: "k",
          children: [
            { kind: "text", nodeId: "record-0-text", text: "t" },
            { kind: "text", nodeId: "record-0-source", text: "Source (package-supplied): s" },
            { kind: "text", nodeId: "record-0-by", text: "Saved 2026-12-03 07:33 UTC" },
          ],
        },
      ],
    };
    const [item] = parseMemoryPanel(root);
    expect(item).toEqual({
      id: "k",
      text: "t",
      source: "s",
      learnedAt: Date.UTC(2026, 11, 3, 7, 33),
    });
    expect(item).not.toHaveProperty("where");
  });
});

describe("command outcomes", () => {
  it("reports an admitted command that failed, and one that finished before its reply was read", async () => {
    const runtime = fakeRuntime({ goal: true, manualOutcomes: true });
    const surface = await open(runtime);
    const seen: string[] = [];
    surface.onFailure((failure) => seen.push(`${failure.command}: ${failure.reason}`));
    const started = surface.goal?.start("a");
    runtime.finish(1, { status: "failed", reason: "transition refused" });
    await started;
    // The report outruns the admission reply: it waits for the command to be watched.
    runtime.finish(2, { status: "cancelled" });
    await surface.goal?.pause();
    runtime.finish(3, {
      status: "completed",
      output: JSON.stringify({ result: '{"kind":"deleted"}' }),
    });
    await surface.goal?.pause();
    runtime.finish(4, {
      status: "completed",
      output: JSON.stringify({
        result: JSON.stringify({ kind: "refused", reason: "No such memory" }),
      }),
    });
    await surface.goal?.pause();
    expect(seen).toEqual([
      "goal: transition refused",
      "goal: the command cancelled",
      "goal: No such memory",
    ]);
  });
});
