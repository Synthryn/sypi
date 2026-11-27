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
import type { MemoryItem, MemorySource } from "./memory.ts";
import { createOutcomeTracker, type PluginFailure } from "./plugin-outcomes.ts";
import { bindingOf, type PluginViews } from "./plugin-views.ts";

/** The part of the plugin client the surface needs; the real client and a test double both fit. */
export type PluginPort = Pick<
  PluginContributionClient,
  "subscribeContributions" | "invokePluginCommand" | "onCommandOutcome"
> &
  Partial<Pick<PluginContributionClient, "pluginViewAction">>;

type Replacement = PublicResult<"client.contributions.snapshot">;

/** How long a command's published answer is awaited before the package is reported silent. */
const ANSWER_WAIT_MS = 5000;
/** Delay before the first re-attach after a refused subscription, doubling up to the maximum. */
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 4000;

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
  /**
   * The goal package's command; present whenever the plugin connection is, because the package may
   * be installed after connecting. Without the package it has no state and refuses its commands.
   */
  readonly goal: GoalControl | undefined;
  readonly memory: MemorySource;
  /** The live records of what installed packages contribute. */
  readonly contributions: ContributionFeed;
  /** What they publish: views with live controls, layouts and commands. */
  readonly views: PluginViews;
  /** Re-attach to the session the connection now serves, so goal and panels are its own. */
  follow(identity: PublicIdentity): Promise<void>;
  /** Called for every admitted command that then failed or was refused. Returns the unsubscribe. */
  readonly onFailure: (listener: (failure: PluginFailure) => void) => () => void;
  close(): Promise<void>;
}

/** The most panel pages read for one memory list; a package that keeps naming a next page stops here. */
const MAX_MEMORY_PAGES = 200;

/** The cursor of the page after this one, from the list panel's count line; `undefined` on the last. */
export function nextMemoryPage(root: PublicClientNode): string | undefined {
  if (root.kind !== "group") return undefined;
  const count = root.children.find((child) => child.nodeId === "count");
  return /\nNext: (.+)$/u.exec(count === undefined ? "" : textOf(count))?.[1];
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
  let attachmentId = randomUUID();
  let current: Replacement | undefined;
  let probed = false;
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of listeners) listener();
  };
  const outcomes = createOutcomeTracker(port.onCommandOutcome?.bind(port));
  let unsubscribe: (() => Promise<void>) | undefined;
  let generation = 0;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Subscribe to the registry and panels of `to`. What was read of the previous session is
   * dropped, unless `keep` (the same session re-read after a repair): commands stay usable.
   */
  const attach = async (to: PublicIdentity, keep: boolean): Promise<void> => {
    const mine = ++generation;
    await unsubscribe?.().catch(() => undefined);
    unsubscribe = undefined;
    if (!keep) current = undefined;
    probed = false;
    attachmentId = randomUUID();
    const stop = await port.subscribeContributions(
      { attachmentId, identity: to, afterCursor: "0" },
      (replacement) => {
        if (mine !== generation) return;
        current = replacement;
        changed();
      },
      () => {
        if (mine !== generation) return;
        // The runtime asked for a repair or a frame did not parse: what was read is stale, so
        // read it again, keeping what is shown until the new read lands, instead of leaving the
        // session without its packages for good.
        void settle(to, RETRY_FIRST_MS, true);
      },
    );
    if (mine === generation && !closed) unsubscribe = stop;
    else await stop().catch(() => undefined);
  };
  /**
   * Attaches to `to`; a refusal (the runtime is still loading its packages) is retried with a
   * growing delay, so one early failure never leaves the whole session without plugin commands.
   */
  const settle = async (
    to: PublicIdentity,
    delayMs: number = RETRY_FIRST_MS,
    keep = false,
  ): Promise<void> => {
    clearTimeout(retryTimer);
    try {
      await attach(to, keep);
    } catch {
      if (!keep) current = undefined;
      if (!closed) {
        retryTimer = setTimeout(
          () => void settle(to, Math.min(delayMs * 2, RETRY_MAX_MS), keep),
          delayMs,
        );
        retryTimer.unref();
      }
    }
    changed();
  };
  await settle(identity);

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
      const admitted = await port.invokePluginCommand({
        attachmentId,
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: profile,
        expectedConfigRevision: replacement.snapshot.configRevision,
        submissionId: randomUUID(),
        arguments: args,
      });
      outcomes.watch(admitted.invocationId, { package: pkg, command: name });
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

  /** One panel page after `after` (the first when `undefined`): its records and the next cursor. */
  const memoryPage = async (
    after: string | undefined,
  ): Promise<
    | { readonly ok: true; readonly items: MemoryItem[]; readonly next: string | undefined }
    | { readonly ok: false; readonly reason: string }
  > => {
    const before = revisionOf("memory", "memory");
    const asked = await invoke("memory", "memory-list", after === undefined ? null : { after });
    if (!asked.ok) return asked;
    const view = (await answered(() => revisionOf("memory", "memory") !== before))
      ? latestView("memory", "memory")
      : undefined;
    return view === undefined
      ? { ok: false, reason: "the memory package did not answer" }
      : { ok: true, items: parseMemoryPanel(view.root), next: nextMemoryPage(view.root) };
  };
  const listMemory: MemorySource["list"] = async () => {
    const items: MemoryItem[] = [];
    let after: string | undefined;
    for (let pages = 0; pages < MAX_MEMORY_PAGES; pages++) {
      const page = await memoryPage(after);
      if (!page.ok) return page;
      items.push(...page.items);
      if (page.next === undefined) return { ok: true, items };
      if (page.next === after) break;
      after = page.next;
    }
    return { ok: false, reason: "the memory package kept naming another page" };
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
  const goal: GoalControl = {
    async state() {
      if (commandOf("goal", "goal") === undefined) return undefined;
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

  const contributions: ContributionFeed = {
    records: () => current?.snapshot.records ?? [],
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const views: PluginViews = {
    ...contributions,
    deliveries: () =>
      current === undefined
        ? []
        : current.snapshot.deliveries.map(({ deliveryId, delivery }) => ({
            deliveryId,
            delivery,
            binding:
              delivery.kind === "notification"
                ? undefined
                : bindingOf(delivery.view, current?.viewBindings ?? []),
          })),
    layout: () => current?.snapshot.layout ?? [],
    async action(request) {
      if (port.pluginViewAction === undefined) return { ok: false, reason: "no plugin views" };
      try {
        await port.pluginViewAction({ ...request, attachmentId });
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    run: (pkg, name, text) => invoke(pkg, name, text === undefined ? null : { text }),
  };

  return {
    goal,
    memory,
    contributions,
    views,
    async follow(to) {
      await settle(to);
    },
    onFailure: outcomes.onFailure,
    async close() {
      closed = true;
      clearTimeout(retryTimer);
      listeners.clear();
      outcomes.close();
      await unsubscribe?.().catch(() => undefined);
    },
  };
}
