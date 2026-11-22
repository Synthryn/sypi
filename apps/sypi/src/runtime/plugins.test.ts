import { describe, expect, it } from "vitest";
import type {
  PublicClientNode,
  PublicIdentity,
  PublicParams,
  PublicResult,
  PublicView,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { openPluginSurface, parseGoalPanel, parseMemoryPanel, type PluginPort } from "./plugins.ts";

/** The goal package's panel text, as its host publishes it (`GoalConsumer.panelText`). */
const goalPanelText = (objective: string, phase: string, step: number): string =>
  `Goal: ${objective}\nProgress: working\nWorkflow: ${phase}\nStep: ${String(step)}\nSteps run as host child work.`;

type Replacement = PublicResult<"client.contributions.snapshot">;
type Invocation = PublicParams<"client.command.invoke">;

const IDENTITY: PublicIdentity = { runtimeId: "rt", historyId: "h", sessionId: "s" };

const command = (pkg: string, name: string, revision = "r1"): ContributionRecord => ({
  key: { origin: "local", packageId: pkg, contributionId: name, generation: "g" },
  package: {
    origin: "local",
    id: pkg,
    digest: "d",
    version: { major: 0, minor: 1, patch: 0 },
  },
  registrationId: `${pkg}/${name}`,
  revision,
  state: "eligible",
  descriptor: {
    kind: "command",
    contributionId: name,
    name,
    description: name,
    placement: { surface: "command-palette", position: 0 },
    handler: { id: name, inputContract: "json-v1", outputContract: "json-v1" },
  },
});

const view = (pkg: string, viewId: string, root: PublicClientNode): PublicView => ({
  target: { identity: IDENTITY, operationId: "op" },
  execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c1" },
  scope: {
    pluginId: pkg,
    pluginGeneration: "g",
    viewId,
    viewRevision: `v${Math.random()}`,
  },
  requiredInteractions: ["text"],
  fallback: { kind: "text", text: "fallback" },
  root,
});

interface Memory {
  id: string;
  text: string;
  source: string;
  writtenAt: number;
}

const memoryRoot = (items: readonly Memory[]): PublicClientNode => ({
  kind: "group",
  nodeId: "memory",
  label: "Memories",
  children: [
    { kind: "text", nodeId: "count", text: `Showing ${items.length} of ${items.length} memories.` },
    ...items.map(
      (item, index): PublicClientNode => ({
        kind: "group",
        nodeId: `record-${index}`,
        label: item.id,
        children: [
          { kind: "text", nodeId: `record-${index}-text`, text: item.text },
          {
            kind: "text",
            nodeId: `record-${index}-source`,
            text: `Source (package-supplied): ${item.source}`,
          },
          {
            kind: "text",
            nodeId: `record-${index}-by`,
            text: `Written by: ${JSON.stringify({ writtenAt: item.writtenAt, sessionId: "s" })}`,
          },
        ],
      }),
    ),
  ],
});

/**
 * A runtime that holds the goal and memory packages' commands and answers them the way the
 * packages do: it admits the command, then publishes a panel. Commands naming a revision other
 * than the registry's current one are refused, as the runtime does.
 */
function fakeRuntime(packages: { goal?: boolean; memory?: boolean }) {
  const invoked: Invocation[] = [];
  const delivered: PublicView[] = [];
  let revision = "r1";
  let push: ((replacement: Replacement) => void) | undefined;
  let goal: { text: string; phase: string; step: number } | undefined;
  let memories: Memory[] = [
    { id: "tea", text: "likes green tea", source: "chat", writtenAt: 1000 },
  ];
  const records = (): ContributionRecord[] => [
    ...(packages.goal === true ? [command("goal", "goal", revision)] : []),
    ...(packages.memory === true
      ? ["memory-list", "memory-delete", "memory-update"].map((name) =>
          command("memory", name, revision),
        )
      : []),
  ];
  const replacement = (): Replacement => ({
    snapshot: {
      identity: IDENTITY,
      cursor: { streamId: "st", sequence: String(delivered.length) },
      registryRevision: revision,
      configRevision: "c1",
      records: records(),
      deliveries: delivered.map((item, index) => ({
        deliveryId: `d${index}`,
        delivery: { kind: "panel", view: item },
      })),
    },
    viewBindings: [],
  });
  const publish = (next: PublicView): void => {
    delivered.push(next);
    push?.(replacement());
  };
  const publishGoal = (): void => {
    if (goal === undefined) return;
    const text = goalPanelText(goal.text, goal.phase, goal.step);
    publish(view("goal", "goal-progress", { kind: "text", nodeId: "progress", text }));
  };
  const run = (params: Invocation): void => {
    const args = params.arguments as { text?: string; id?: string } | null;
    switch (params.command.registrationId) {
      case "goal/goal":
        if (args?.text === "resume" && goal !== undefined) goal = { ...goal, phase: "running" };
        else if (args?.text === "stop" && goal !== undefined) goal = { ...goal, phase: "stopped" };
        else if (args?.text !== "status" && args?.text !== undefined) {
          goal = { text: args.text, phase: "running", step: 0 };
        }
        publishGoal();
        break;
      case "memory/memory-delete":
        memories = memories.filter((item) => item.id !== args?.text);
        break;
      case "memory/memory-update":
        memories = memories.map((item) =>
          item.id === args?.id ? { ...item, text: String(args.text) } : item,
        );
        break;
      default:
        publish(view("memory", "memory", memoryRoot(memories)));
    }
  };
  const port: PluginPort = {
    subscribeContributions: async (_params, listener) => {
      push = listener;
      listener(replacement());
      return () => Promise.resolve();
    },
    invokePluginCommand: async (params) => {
      const known = records().find(
        (record) => record.registrationId === params.command.registrationId,
      );
      if (known === undefined || known.revision !== params.command.expectedRevision) {
        throw new Error("revision-conflict");
      }
      invoked.push(params);
      queueMicrotask(() => run(params));
      return { status: "admitted", operationId: "op", invocationId: "inv" };
    },
  };
  return {
    port,
    invoked,
    /** The registry moves on without the client having seen it yet. */
    moveRegistry: () => {
      revision = "r2";
    },
    announce: () => push?.(replacement()),
    setGoal: (text: string, phase: string, step: number) => {
      goal = { text, phase, step };
    },
  };
}

const open = (runtime: ReturnType<typeof fakeRuntime>) =>
  openPluginSurface(runtime.port, IDENTITY, () => "p", 30);

describe("goal through the goal package", () => {
  it("is absent when the package is not installed", async () => {
    const surface = await open(fakeRuntime({}));
    expect(surface.goal).toBeUndefined();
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
    });
    expect(changes).toBeGreaterThan(0);
    await goal.stop();
    await Promise.resolve();
    expect((await goal.state())?.status).toBe("paused");
    await goal.resume();
    await Promise.resolve();
    expect((await goal.state())?.status).toBe("active");
    expect(runtime.invoked.map((call) => call.arguments)).toEqual([
      { text: "status" },
      { text: "Ship the release" },
      { text: "stop" },
      { text: "resume" },
    ]);
  });

  it("refuses a command read at a stale revision and works again after the registry update", async () => {
    const runtime = fakeRuntime({ goal: true });
    const surface = await open(runtime);
    runtime.setGoal("Ship", "stopped", 2);
    runtime.moveRegistry();
    const refused = await surface.goal?.resume();
    expect(refused).toEqual({ ok: false, reason: expect.stringContaining("revision-conflict") });
    expect(runtime.invoked).toHaveLength(0);
    runtime.announce();
    expect(await surface.goal?.resume()).toEqual({ ok: true });
    expect(runtime.invoked).toHaveLength(1);
  });

  it("reads the step and status words back from the panel text", () => {
    expect(parseGoalPanel(goalPanelText("line one\nline two", "completed", 3))).toEqual({
      objective: "line one\nline two",
      status: "complete",
      step: 3,
      note: "working",
    });
    expect(parseGoalPanel("something else")).toBeUndefined();
  });
});

describe("memory through the memory package", () => {
  it("says so when the package is not installed", async () => {
    const surface = await open(fakeRuntime({}));
    expect(await surface.memory.list()).toEqual({
      ok: false,
      reason: expect.stringContaining("does not offer"),
    });
  });

  it("lists with provenance, updates and forgets, reading each change back", async () => {
    const runtime = fakeRuntime({ memory: true });
    const { memory } = await open(runtime);
    expect(await memory.list()).toEqual({
      ok: true,
      items: [{ id: "tea", text: "likes green tea", source: "chat", learnedAt: 1000, where: "s" }],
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
            { kind: "text", nodeId: "record-0-by", text: "Written by: not json" },
          ],
        },
      ],
    };
    expect(parseMemoryPanel(root)).toEqual([{ id: "a: b", text: "t", source: "s" }]);
  });
});
