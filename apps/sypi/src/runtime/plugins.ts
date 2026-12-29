import { randomUUID } from "node:crypto";
import type { PluginContributionClient } from "../../../../packages/client/src/plugin-client.ts";
import type {
  PublicIdentity,
  PublicParams,
  PublicResult,
  PublicView,
} from "../../../../packages/protocol/src/public-session-methods.ts";
import type { ContributionFeed } from "./extensions-peer.ts";
import {
  PLUGIN_ROLE_VIEWS,
  type PluginRole,
} from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { pluginProviders, providerOf } from "./roles.ts";
import { failure, type ControlResult, type GoalControl, type GoalView } from "./control.ts";
import type { MemorySource } from "./memory.ts";
import { createMemorySource } from "./memory-source.ts";
import { textOf } from "./memory-panel.ts";
import { createOutcomeTracker, type PluginFailure } from "./plugin-outcomes.ts";
import { bindingOf, NO_RECORDS, type PluginViews } from "./plugin-views.ts";

export { outcomeControls } from "./plugin-outcomes.ts";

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

/** What the runtime refuses a command with when the settings it was read at have moved. */
const STALE_SETTINGS = /^(configuration|profile) changed$/u;
const SETTINGS_CHANGED = "Settings changed; the package was read again. Run the command again.";

const NOOP = (): void => undefined;

const GOAL_STATUSES: readonly GoalView["status"][] = [
  "active",
  "paused",
  "limited",
  "blocked",
  "complete",
];

/** Reads the goal package's progress panel text back into a view; `undefined` when it is not one. */
export function parseGoalPanel(text: string): GoalView | undefined {
  const fields = new Map<string, string>();
  for (const line of text.split("\n")) {
    const colon = line.indexOf(": ");
    if (colon > 0 && !fields.has(line.slice(0, colon)))
      fields.set(line.slice(0, colon), line.slice(colon + 2));
  }
  const status = GOAL_STATUSES.find((name) => name === fields.get("Workflow"));
  const objective = fields.get("Goal");
  if (status === undefined || objective === undefined) return undefined;
  const [used = "0", budget = "0"] = (fields.get("Tokens") ?? "").split("/");
  const note = fields.get("Progress") ?? "";
  const cost = fields.get("Cost");
  return {
    objective,
    status,
    step: Number(fields.get("Step") ?? 0) || 0,
    tokensUsed: Number(used) || 0,
    ...(Number(budget) > 0 ? { tokenBudget: Number(budget) } : {}),
    elapsedSeconds: Number(fields.get("Elapsed") ?? 0) || 0,
    ...(note === "" ? {} : { note }),
    ...(cost === undefined ? {} : { cost }),
  };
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
  /**
   * Called for every command the person ran that the runtime admitted and that then failed or was
   * refused. Returns the unsubscribe.
   */
  readonly onFailure: (listener: (failure: PluginFailure) => void) => () => void;
  close(): Promise<void>;
}

/** The package id of a role nothing fills; no package has it, so nothing is found or invoked. */
const NO_PROVIDER = "";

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
  let followed = identity;
  let current: Replacement | undefined;
  let probed = false;
  /** Counts the sessions opened: it moves when a session's first snapshot lands, never for later changes. */
  let epoch = 0;
  let opening = false;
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
    followed = to;
    const mine = ++generation;
    await unsubscribe?.().catch(() => undefined);
    unsubscribe = undefined;
    if (!keep) {
      current = undefined;
      opening = true;
      // A re-read of the same session keeps its probe: probing again would publish the goal panel
      // anew, which changes the registry and asks every client to read it again, without end.
      probed = false;
    }
    attachmentId = randomUUID();
    const stop = await port.subscribeContributions(
      { attachmentId, identity: to, afterCursor: "0" },
      (replacement) => {
        if (mine !== generation) return;
        current = replacement;
        if (opening) {
          opening = false;
          epoch++;
        }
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
  // A package filling a role may be listed after the connection: what reads it asks again.
  const stopProviders = pluginProviders.subscribe(changed);

  /** The package filling `role`, its command and the panel it publishes; `NO_PROVIDER` when none is installed. */
  const roleOf = (role: PluginRole) => {
    const provider = providerOf(role);
    return {
      pkg: provider?.package ?? NO_PROVIDER,
      command: provider?.command ?? "",
      view: PLUGIN_ROLE_VIEWS[role] ?? "",
    };
  };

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
    /** The person asked for this run (typed or pressed it); only such a run may ask to keep working. */
    interactive = false,
    /** Resolve only once the command ended, with what the person decided about its request to keep working. */
    untilDone = false,
  ): Promise<ControlResult> {
    const record = commandOf(pkg, name);
    const replacement = current;
    const profile = profileId();
    if (record === undefined || replacement === undefined || profile === undefined) {
      return {
        ok: false,
        reason:
          pkg === NO_PROVIDER
            ? "no installed package fills that role"
            : `the ${pkg} package does not offer ${name}`,
      };
    }
    try {
      const admitted = await port.invokePluginCommand({
        attachmentId,
        command: {
          registrationId: record.registrationId,
          expectedRevision: record.revision,
        },
        profileId: profile,
        expectedConfigRevision: replacement.snapshot.configRevision,
        submissionId: randomUUID(),
        arguments: args,
        ...(interactive ? { interactive: true as const } : {}),
      });
      // A background read that fails changed nothing the person did: only their own runs report.
      if (interactive) outcomes.watch(admitted.invocationId, { package: pkg, command: name });
      if (!untilDone) return { ok: true };
      const done = await outcomes.outcomeOf(admitted.invocationId);
      return done?.continuation === undefined
        ? { ok: true }
        : { ok: true, continuation: done.continuation };
    } catch (error) {
      const result = failure(error);
      // A settings change the registry did not announce: read it again and ask for a retry once.
      if (STALE_SETTINGS.test(result.reason)) {
        void settle(followed, RETRY_FIRST_MS, true);
        return { ok: false, reason: SETTINGS_CHANGED };
      }
      return result;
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

  const memory = createMemorySource({
    installed: () => providerOf("memory-store") !== undefined,
    role: () => roleOf("memory-store"),
    invoke,
    latestView,
    revisionOf,
    answered,
  });

  const goalView = (): GoalView | undefined => {
    const role = roleOf("goal-control");
    const root = latestView(role.pkg, role.view)?.root;
    return root === undefined ? undefined : parseGoalPanel(textOf(root));
  };
  const tellGoal = (
    text: string,
    interactive = true,
    untilDone = false,
  ): Promise<ControlResult> => {
    const role = roleOf("goal-control");
    return invoke(role.pkg, role.command, { text }, interactive, untilDone);
  };
  const goal: GoalControl = {
    async state() {
      const role = roleOf("goal-control");
      if (commandOf(role.pkg, role.command) === undefined) return undefined;
      if (goalView() === undefined && !probed) {
        // A goal saved earlier shows only once the package publishes it again.
        probed = true;
        if ((await tellGoal("status", false)).ok) {
          await answered(() => goalView() !== undefined);
        }
      }
      return goalView();
    },
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: (text) => tellGoal(text, true, true),
    resume: () => tellGoal("resume", true, true),
    pause: () => tellGoal("pause"),
    complete: () => tellGoal("complete"),
    drop: () => tellGoal("drop"),
  };

  // One shared array: views read it through useSyncExternalStore, which needs a stable snapshot.
  const contributions: ContributionFeed = {
    records: () => current?.snapshot.records ?? NO_RECORDS,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const views: PluginViews = {
    ...contributions,
    epoch: () => epoch,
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
    run: (pkg, name, text) => invoke(pkg, name, text === undefined ? null : { text }, true),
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
      stopProviders();
      listeners.clear();
      outcomes.close();
      await unsubscribe?.().catch(() => undefined);
    },
  };
}
