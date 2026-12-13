import type { PublicClientNode } from "../../../../packages/protocol/src/public-session-nodes.ts";
import type {
  PublicIdentity,
  PublicParams,
  PublicResult,
  PublicView,
} from "../../../../packages/protocol/src/public-session-methods.ts";
import type { CommandOutcome } from "../../../../packages/client/src/plugin-client.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { openPluginSurface, type PluginPort } from "../../../../apps/sypi/src/runtime/plugins.ts";
import { setPluginProviders } from "../../../../apps/sypi/src/runtime/roles.ts";

/** The goal package's panel text, as the package publishes it. */
export const goalPanelText = (
  objective: string,
  phase: string,
  step: number,
  extra: { used?: number; budget?: number; elapsed?: number; note?: string } = {},
): string =>
  `Goal: ${objective.replace(/\s+/gu, " ")}\nProgress: ${extra.note ?? "working"}\nWorkflow: ${phase}\nStep: ${String(step)}\nTokens: ${String(extra.used ?? 0)}/${String(extra.budget ?? 0)}\nElapsed: ${String(extra.elapsed ?? 0)}\n\n/goal pause, resume, complete, drop or budget <tokens>.`;

type Replacement = PublicResult<"client.contributions.snapshot">;
type Invocation = PublicParams<"client.command.invoke">;

export const IDENTITY: PublicIdentity = { runtimeId: "rt", historyId: "h", sessionId: "s" };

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

export const view = (pkg: string, viewId: string, root: PublicClientNode): PublicView => ({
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

export interface Memory {
  id: string;
  text: string;
  source: string;
  writtenAt: number;
}

/** One panel page of the memory package: the count line (naming the next page) and the records. */
export const memoryRoot = (
  items: readonly Memory[],
  total: number = items.length,
  next?: string,
  pending?: { id: string; text: string; sources: readonly string[] },
): PublicClientNode => ({
  kind: "group",
  nodeId: "memory",
  label: "Memories",
  children: [
    {
      kind: "text",
      nodeId: "count",
      text: `Showing ${items.length} of ${total} memories${next === undefined ? "" : " (more)"}.${next === undefined ? "" : `\nNext: ${next}`}`,
    },
    ...(pending === undefined
      ? []
      : [
          {
            kind: "group",
            nodeId: "pending",
            label: pending.id,
            children: [
              { kind: "text", nodeId: "pending-text", text: pending.text },
              {
                kind: "text",
                nodeId: "pending-sources",
                text: `From: ${pending.sources.join(", ")}`,
              },
            ],
          } satisfies PublicClientNode,
        ]),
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
            text: `Saved ${new Date(item.writtenAt).toISOString().slice(0, 16).replace("T", " ")} UTC`,
          },
        ],
      }),
    ),
  ],
});

/** Records a package lists per panel page; the real package fills 30 of the view's 32 children. */
const PAGE = 30;

/**
 * A runtime that holds the goal and memory packages' commands and answers them the way the
 * packages do: it admits the command, then publishes a panel. Commands naming a revision other
 * than the registry's current one are refused, as the runtime does. `install` adds a package after
 * the client connected, as a plugin installed while the app runs.
 */
export function fakeRuntime(packages: {
  goal?: boolean;
  memory?: boolean;
  /** The test reports every outcome itself with `finish`; otherwise each command completes at once. */
  manualOutcomes?: boolean;
}) {
  let decision: CommandOutcome["continuation"];
  const invoked: Invocation[] = [];
  const delivered: PublicView[] = [];
  const outcomeListeners = new Set<(outcome: CommandOutcome) => void>();
  let revision = "r1";
  let admitted = 0;
  let configRevision = "c1";
  let push: ((replacement: Replacement) => void) | undefined;
  let repair: ((error: unknown) => void) | undefined;
  let subscriptions = 0;
  let goal: { text: string; phase: string; step: number } | undefined;
  let memories: Memory[] = [
    { id: "tea", text: "likes green tea", source: "chat", writtenAt: 60000 },
  ];
  let pending: { id: string; text: string; sources: readonly string[] } | undefined;
  /** The installed packages' manifests declare the roles they fill, as the extensions list reports them. */
  const declareRoles = (): void =>
    setPluginProviders([
      ...(packages.goal === true
        ? [{ id: "goal", provides: [{ role: "goal-control" as const, command: "goal" }] }]
        : []),
      ...(packages.memory === true
        ? [{ id: "memory", provides: [{ role: "memory-store" as const, command: "memory-list" }] }]
        : []),
    ]);
  declareRoles();
  const records = (): ContributionRecord[] => [
    ...(packages.goal === true ? [command("goal", "goal", revision)] : []),
    ...(packages.memory === true
      ? [
          "memory-list",
          "memory-delete",
          "memory-update",
          "memory-reflect-apply",
          "memory-reflect-discard",
        ].map((name) => command("memory", name, revision))
      : []),
  ];
  const replacement = (): Replacement => ({
    snapshot: {
      identity: IDENTITY,
      cursor: { streamId: "st", sequence: String(delivered.length) },
      registryRevision: revision,
      configRevision,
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
    const text = goal === undefined ? "" : goalPanelText(goal.text, goal.phase, goal.step);
    publish(view("goal", "goal-progress", { kind: "text", nodeId: "progress", text }));
  };
  const publishMemoryPage = (after: string | undefined): void => {
    const from = after === undefined ? 0 : memories.findIndex((item) => item.id === after) + 1;
    const page = memories.slice(from, from + PAGE);
    const more = from + PAGE < memories.length;
    publish(
      view(
        "memory",
        "memory",
        memoryRoot(page, memories.length, more ? page.at(-1)?.id : undefined, pending),
      ),
    );
  };
  const run = (params: Invocation): void => {
    const args = params.arguments as { text?: string; id?: string; after?: string } | null;
    switch (params.command.registrationId) {
      case "goal/goal":
        if (args?.text === "resume" && goal !== undefined) goal = { ...goal, phase: "active" };
        else if (args?.text === "pause" && goal !== undefined) goal = { ...goal, phase: "paused" };
        else if (args?.text === "complete" && goal !== undefined)
          goal = { ...goal, phase: "complete" };
        else if (args?.text === "drop") goal = undefined;
        else if (args?.text !== "status" && args?.text !== undefined) {
          goal = { text: args.text, phase: "active", step: 0 };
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
      case "memory/memory-reflect-apply":
        if (pending !== undefined)
          memories = [
            ...memories,
            { id: pending.id, text: pending.text, source: "reflection", writtenAt: 2000 },
          ];
        pending = undefined;
        break;
      case "memory/memory-reflect-discard":
        pending = undefined;
        break;
      default:
        publishMemoryPage(args?.after);
    }
  };
  const port: PluginPort = {
    subscribeContributions: async (_params, listener, onError) => {
      push = listener;
      repair = onError;
      subscriptions++;
      listener(replacement());
      return () => Promise.resolve();
    },
    invokePluginCommand: async (params) => {
      if (params.expectedConfigRevision !== configRevision) {
        throw new Error("configuration changed");
      }
      const known = records().find(
        (record) => record.registrationId === params.command.registrationId,
      );
      if (known === undefined || known.revision !== params.command.expectedRevision) {
        throw new Error("revision-conflict");
      }
      invoked.push(params);
      const invocationId = `inv-${++admitted}`;
      queueMicrotask(() => {
        run(params);
        if (packages.manualOutcomes) return;
        const text = (params.arguments as { text?: string } | null)?.text;
        // Only a command that starts or resumes work asks to keep going.
        const asks = text !== undefined && !["pause", "complete", "drop", "status"].includes(text);
        for (const listener of outcomeListeners)
          listener({
            invocationId,
            status: "completed",
            ...(decision !== undefined && asks ? { continuation: decision } : {}),
          });
      });
      return { status: "admitted", operationId: "op", invocationId };
    },
    onCommandOutcome: (listener) => {
      outcomeListeners.add(listener);
      return () => void outcomeListeners.delete(listener);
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
    subscriptions: () => subscriptions,
    /** The runtime asks the client to read this session again from a new subscription. */
    repair: () => repair?.(new Error("contribution subscription requires repair")),
    /** A package's settings changed and the runtime has not announced it to this client yet. */
    moveConfig: () => {
      configRevision = "c2";
    },
    /** A package installed after the client connected: the registry changes and says so. */
    install: (name: "goal" | "memory") => {
      packages[name] = true;
      declareRoles();
      revision = `r${revision}`;
      push?.(replacement());
    },
    setGoal: (text: string, phase: string, step: number) => {
      goal = { text, phase, step };
    },
    propose: (summary: { id: string; text: string; sources: readonly string[] }) => {
      pending = summary;
    },
    setMemories: (items: Memory[]) => {
      memories = items;
    },
    /** What the person answers to the request to keep working that the next commands make. */
    decide: (answer: CommandOutcome["continuation"]) => {
      decision = answer;
    },
    /** The runtime reporting how the command admitted as the `n`th one ended. */
    finish: (n: number, outcome: Omit<CommandOutcome, "invocationId">) => {
      for (const listener of outcomeListeners) listener({ invocationId: `inv-${n}`, ...outcome });
    },
  };
}

/** The scripted runtime `fakeRuntime` returns. */
export type FakeRuntime = ReturnType<typeof fakeRuntime>;

export const open = (runtime: FakeRuntime) =>
  openPluginSurface(runtime.port, IDENTITY, () => "p", 30);
