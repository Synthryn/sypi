import { randomUUID } from "node:crypto";
import type { PluginContributionClient } from "../../../../packages/client/src/plugin-client.ts";
import type {
  PublicClientNode,
  PublicIdentity,
  PublicParams,
  PublicResult,
  PublicView,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import type { ContributionFeed } from "./extensions-peer.ts";
import { failure, type ControlResult, type GoalControl, type GoalView } from "./control.ts";
import { unavailableMemory, type MemoryItem, type MemorySource } from "./memory.ts";

/** The part of the plugin client the surface needs; the real client and a test double both fit. */
export type PluginPort = Pick<
  PluginContributionClient,
  "subscribeContributions" | "invokePluginCommand"
>;

type Replacement = PublicResult<"client.contributions.snapshot">;

/** How long a command's published answer is awaited before the package is reported silent. */
const ANSWER_WAIT_MS = 5000;

const NOOP = (): void => undefined;

const PHASES: Record<string, GoalView["status"]> = {
  running: "active",
  stopping: "paused",
  stopped: "paused",
  unknown: "paused",
  completed: "complete",
};

/** Reads the goal package's progress panel text back into a view; `undefined` when it is not one. */
export function parseGoalPanel(text: string): GoalView | undefined {
  const match = /^Goal: ([\s\S]*)\nProgress: ([\s\S]*)\nWorkflow: (\w+)\nStep: (\d+)\n/u.exec(text);
  const status = PHASES[match?.[3] ?? ""];
  if (match === null || status === undefined) return undefined;
  return {
    objective: match[1] ?? "",
    status,
    step: Number(match[4]),
    ...(match[2] === "" ? {} : { note: match[2] }),
  };
}

const textOf = (node: PublicClientNode): string => (node.kind === "text" ? node.text : "");

/** Reads the memory package's list panel (one labelled group per record) back into items. */
export function parseMemoryPanel(root: PublicClientNode): MemoryItem[] {
  if (root.kind !== "group") return [];
  return root.children.flatMap((group) => {
    if (group.kind !== "group" || !group.nodeId.startsWith("record-")) return [];
    const part = (suffix: string): string =>
      textOf(group.children.find((child) => child.nodeId.endsWith(suffix)) ?? group);
    let provenance: { writtenAt?: unknown; sessionId?: unknown } = {};
    try {
      provenance = JSON.parse(part("-by").replace(/^Written by: /u, "")) as typeof provenance;
    } catch {
      // A record without readable provenance is still listed.
    }
    const { writtenAt, sessionId } = provenance;
    return [
      {
        id: group.label,
        text: part("-text"),
        source: part("-source").replace(/^Source \(package-supplied\): /u, ""),
        ...(typeof writtenAt === "number" ? { learnedAt: writtenAt } : {}),
        ...(typeof sessionId === "string" ? { where: sessionId } : {}),
      },
    ];
  });
}

export interface PluginSurface {
  /** Present only when the goal package offers its command. */
  readonly goal: GoalControl | undefined;
  readonly memory: MemorySource;
  /** The live records of what installed packages contribute. */
  readonly contributions: ContributionFeed;
  close(): Promise<void>;
}

/**
 * Goal and memory through the packages' own commands and published panels. Every command names
 * the registration and revision it was read at and the configuration revision of the snapshot, so
 * the runtime refuses it when either has moved; the surface never retries around a refusal.
 */
export async function openPluginSurface(
  port: PluginPort,
  identity: PublicIdentity,
  profileId: () => string | undefined,
  answerWaitMs: number = ANSWER_WAIT_MS,
): Promise<PluginSurface> {
  const attachmentId = randomUUID();
  let current: Replacement | undefined;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of listeners) listener();
  };
  let unsubscribe: (() => Promise<void>) | undefined;
  try {
    unsubscribe = await port.subscribeContributions(
      { attachmentId, identity, afterCursor: "0" },
      (replacement) => {
        current = replacement;
        changed();
      },
      () => {
        current = undefined;
        changed();
      },
    );
  } catch {
    return {
      goal: undefined,
      memory: unavailableMemory(),
      contributions: { records: () => [], subscribe: () => NOOP },
      close: () => Promise.resolve(),
    };
  }

  const commandOf = (pkg: string, name: string) =>
    current?.snapshot.records.find(
      (record) =>
        record.state === "eligible" &&
        record.descriptor.kind === "command" &&
        record.package.id === pkg &&
        record.descriptor.name === name,
    );
  const latestView = (pkg: string, viewId: string): PublicView | undefined =>
    current?.snapshot.deliveries
      .flatMap(({ delivery }) =>
        delivery.kind === "panel" &&
        delivery.view.scope.pluginId === pkg &&
        delivery.view.scope.viewId === viewId
          ? [delivery.view]
          : [],
      )
      .at(-1);
  const revisionOf = (pkg: string, viewId: string): string | undefined =>
    latestView(pkg, viewId)?.scope.viewRevision;

  async function invoke(
    pkg: string,
    name: string,
    args: PublicParams<"client.command.invoke">["arguments"],
  ): Promise<ControlResult> {
    const record = commandOf(pkg, name);
    const replacement = current;
    const profile = profileId();
    if (record === undefined || replacement === undefined || profile === undefined) {
      return { ok: false, reason: `the ${pkg} package does not offer ${name}` };
    }
    try {
      await port.invokePluginCommand({
        attachmentId,
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: profile,
        expectedConfigRevision: replacement.snapshot.configRevision,
        submissionId: randomUUID(),
        arguments: args,
      });
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }

  /** True once `done` holds after a change, false when the package stays silent. */
  const answered = async (done: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + answerWaitMs;
    while (!done()) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      let wake: () => void = NOOP;
      const waited = new Promise<void>((resolve) => {
        wake = resolve;
      });
      listeners.add(wake);
      const timer = setTimeout(wake, left);
      await waited;
      clearTimeout(timer);
      listeners.delete(wake);
    }
    return true;
  };

  const listMemory: MemorySource["list"] = async () => {
    const before = revisionOf("memory", "memory");
    const asked = await invoke("memory", "memory-list", null);
    if (!asked.ok) return asked;
    const view = (await answered(() => revisionOf("memory", "memory") !== before))
      ? latestView("memory", "memory")
      : undefined;
    return view === undefined
      ? { ok: false, reason: "the memory package did not answer" }
      : { ok: true, items: parseMemoryPanel(view.root) };
  };
  /** Runs a change, then reads the list back: the package acknowledges commands, it does not report them. */
  const changeMemory = async (
    run: Promise<ControlResult>,
    holds: (items: readonly MemoryItem[]) => boolean,
    refusal: string,
  ): Promise<ControlResult> => {
    const result = await run;
    if (!result.ok) return result;
    const listing = await listMemory();
    if (!listing.ok) return listing;
    return holds(listing.items) ? { ok: true } : { ok: false, reason: refusal };
  };
  const memory: MemorySource = {
    list: listMemory,
    update: (id, text) =>
      changeMemory(
        invoke("memory", "memory-update", { id, text }),
        (items) => items.some((item) => item.id === id && item.text === text),
        "the memory package did not change that memory",
      ),
    forget: (id) =>
      changeMemory(
        invoke("memory", "memory-delete", { text: id }),
        (items) => items.every((item) => item.id !== id),
        "the memory package did not delete that memory",
      ),
  };

  const goalView = (): GoalView | undefined => {
    const root = latestView("goal", "goal-progress")?.root;
    return root === undefined ? undefined : parseGoalPanel(textOf(root));
  };
  let probed = false;
  const goal: GoalControl | undefined =
    commandOf("goal", "goal") === undefined
      ? undefined
      : {
          async state() {
            if (goalView() === undefined && !probed) {
              // A goal saved earlier shows only once the package publishes it again.
              probed = true;
              if ((await invoke("goal", "goal", { text: "status" })).ok) {
                await answered(() => goalView() !== undefined);
              }
            }
            return goalView();
          },
          onChanged(listener) {
            listeners.add(listener);
            return () => void listeners.delete(listener);
          },
          start: (objective) => invoke("goal", "goal", { text: objective }),
          resume: () => invoke("goal", "goal", { text: "resume" }),
          stop: () => invoke("goal", "goal", { text: "stop" }),
        };

  return {
    goal,
    memory,
    contributions: {
      records: () => current?.snapshot.records ?? [],
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    async close() {
      listeners.clear();
      await unsubscribe?.().catch(() => undefined);
    },
  };
}
