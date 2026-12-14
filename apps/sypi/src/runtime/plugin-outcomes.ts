import type { CommandOutcome } from "../../../../packages/client/src/plugin-client.ts";

/** A command the runtime admitted that then did not work. */
export interface PluginFailure {
  readonly package: string;
  readonly command: string;
  readonly reason: string;
}

/** This window's answer to whether a plugin with permission only in `folder` may work in every folder. */
export interface PluginPermissionAnswer {
  readonly name: string;
  readonly folder: string;
  readonly choice: "allow" | "deny";
}

/** The plugin outcomes the runtime reports to the client. */
export interface PluginOutcomeControl {
  /** Called when a plugin command the runtime admitted failed or was refused; returns the unsubscribe. */
  onPluginFailure?: (listener: (failure: PluginFailure) => void) => () => void;
  /** Called when this window answered whether a plugin may work in every folder; returns the unsubscribe. */
  onPluginPermission?: (listener: (answer: PluginPermissionAnswer) => void) => () => void;
}

/** Outcomes and watches kept at once; a runtime that never reports one cannot grow them. */
const KEPT = 64;

/**
 * Why `outcome` counts as a failure, in the runtime's words or the package's own refusal;
 * `undefined` when the command did its work.
 */
export function failureReason(outcome: CommandOutcome): string | undefined {
  // A package that failed with a thrown error reports it as "Error: <message>": the person reads the message.
  if (outcome.status !== "completed")
    return outcome.reason?.replace(/^Error:\s*/u, "") ?? `the command ${outcome.status}`;
  if (outcome.output === undefined) return undefined;
  try {
    const answer: unknown = JSON.parse(outcome.output);
    const result = (answer as { result?: unknown } | null)?.result;
    const refusal: unknown = typeof result === "string" ? JSON.parse(result) : undefined;
    const { kind, reason } = (refusal ?? {}) as { kind?: unknown; reason?: unknown };
    return kind === "refused" && typeof reason === "string" ? reason : undefined;
  } catch {
    return undefined;
  }
}

const oldest = <K>(map: Map<K, unknown>): K | undefined => map.keys().next().value;

/**
 * Matches the runtime's outcome reports to the commands this client invoked and tells listeners
 * of the ones that failed. An outcome that arrives before its admission reply is processed waits
 * for `watch`.
 */
export function createOutcomeTracker(
  subscribe: ((listener: (outcome: CommandOutcome) => void) => () => void) | undefined,
) {
  const watching = new Map<string, Omit<PluginFailure, "reason">>();
  const early = new Map<string, CommandOutcome>();
  const listeners = new Set<(failure: PluginFailure) => void>();
  const finished = new Map<string, CommandOutcome>();
  const waiting = new Map<string, (outcome: CommandOutcome | undefined) => void>();
  const settle = (outcome: CommandOutcome, ran: Omit<PluginFailure, "reason">): void => {
    const reason = failureReason(outcome);
    if (reason !== undefined) for (const listener of listeners) listener({ ...ran, reason });
  };
  const stop = subscribe?.((outcome) => {
    finished.set(outcome.invocationId, outcome);
    if (finished.size > KEPT) finished.delete(oldest(finished) ?? "");
    waiting.get(outcome.invocationId)?.(outcome);
    waiting.delete(outcome.invocationId);
    const ran = watching.get(outcome.invocationId);
    if (ran !== undefined) {
      watching.delete(outcome.invocationId);
      settle(outcome, ran);
      return;
    }
    early.set(outcome.invocationId, outcome);
    if (early.size > KEPT) early.delete(oldest(early) ?? "");
  });
  return {
    watch: (invocationId: string, ran: Omit<PluginFailure, "reason">): void => {
      const seen = early.get(invocationId);
      if (seen !== undefined) {
        early.delete(invocationId);
        settle(seen, ran);
        return;
      }
      watching.set(invocationId, ran);
      if (watching.size > KEPT) watching.delete(oldest(watching) ?? "");
    },
    /** How the command ended; `undefined` when the tracker closes first. */
    outcomeOf: (invocationId: string): Promise<CommandOutcome | undefined> => {
      const seen = finished.get(invocationId);
      if (seen !== undefined) return Promise.resolve(seen);
      return new Promise((resolve) => waiting.set(invocationId, resolve));
    },
    onFailure: (listener: (failure: PluginFailure) => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close: (): void => {
      stop?.();
      for (const resolve of waiting.values()) resolve(undefined);
      waiting.clear();
      finished.clear();
      listeners.clear();
      watching.clear();
      early.clear();
    },
  };
}

/** What a runtime control reports of the commands the packages ran: the ones that failed. */
export const outcomeControls = (plugins: {
  readonly onFailure: (listener: (failure: PluginFailure) => void) => () => void;
}) => ({ onPluginFailure: plugins.onFailure });
