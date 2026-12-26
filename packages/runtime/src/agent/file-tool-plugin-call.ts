import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { Journal } from "../storage/journal.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { runToolsFor } from "./run-tools.ts";
import type { FileToolCall, McpToolResult, PluginModelToolResult } from "./file-tool-prepare.ts";
import type { AdmittedSubmission } from "./file-turn-core.ts";

type McpCall = Extract<FileToolCall, { readonly kind: "mcp-tool" }>;
export type PluginToolCall = McpCall & {
  readonly binding: Extract<McpCall["binding"], { readonly plugin: unknown }>;
};

/** What one plugin tool call produced; `reconcile` ends the batch. */
export interface PluginCallOutcome {
  readonly result?: McpToolResult | PluginModelToolResult;
  readonly reconcile?: true;
}

/** Records, runs and settles one plugin tool call. `onDispatched` fires once it is past approval. */
export async function runPluginCall(
  admitted: AdmittedSubmission,
  call: PluginToolCall,
  journal: Journal | undefined,
  signal?: AbortSignal,
  onDispatched?: () => void,
): Promise<PluginCallOutcome> {
  const { binding } = call;
  const execution = admitted.execution;
  const scope = admitted.admission.scope;
  // Set as the call advances: whether it may have run, and how to record why not.
  let invoked = false;
  let retainFailure: ((outcome: "failed" | "unknown", reason: string) => Promise<void>) | undefined;
  try {
    if (
      !journal ||
      !binding.authorizeInvocation() ||
      binding.execution.profileId !== execution.profileId ||
      binding.execution.runId !== execution.runId ||
      binding.execution.generation !== execution.generation ||
      binding.execution.configRevision !== execution.configRevision
    )
      return { result: { status: "denied", reason: "policy" } };
    const operation = {
      kind: "plugin-tool",
      alias: binding.alias,
      binding: binding.plugin as unknown as ControlValue,
      execution: { ...execution },
      arguments: call.arguments,
    };
    const intent = await journal.recordIntent(scope, call.callId, operation);
    if (!intent.created) return { reconcile: true };
    const { effect } = intent;
    if (effect)
      retainFailure = (outcome, reason) => {
        retainFailure = undefined; // one original per effect
        return binding.retainFailure(effect, operation, outcome, reason);
      };
    invoked = true;
    const invocation = await binding.invoke(call.arguments, signal, call.callId, onDispatched);
    if (invocation.status === "completed" && effect) {
      retainFailure = undefined;
      await binding.retain(effect, operation, invocation.output ?? null);
    }
    if (invocation.status === "unknown") {
      const diagnostic =
        invocation.reason === undefined ? undefined : failureReason(journal, invocation.reason);
      await retainFailure?.("unknown", diagnostic ?? "The outcome is unknown");
      return {
        result: {
          status: "reconcile",
          reason: "outcome-unknown",
          ...(diagnostic === undefined ? {} : { diagnostic }),
        },
        reconcile: true,
      };
    }
    const failure =
      invocation.status === "failed" ? failureReason(journal, invocation.reason ?? "") : undefined;
    if (failure !== undefined) await retainFailure?.("failed", failure);
    const settled = await journal.recordResult(
      scope,
      call.callId,
      invocation.status === "completed"
        ? "completed"
        : failure === undefined
          ? "cancelled"
          : "failed",
    );
    // The dispatcher settles admitted work under its lease and live consent, not discovery.
    if (!settled.created) return { reconcile: true };
    return {
      result:
        invocation.status === "completed"
          ? {
              status: "completed",
              operation: "plugin-tool",
              value: invocation.output ?? null,
              trust: "untrusted",
              provenance: {
                key: { ...binding.plugin.key },
                version: { ...binding.plugin.package.version },
                registrationId: binding.plugin.registrationId,
                registrationRevision: binding.plugin.registrationRevision,
              },
            }
          : failure === undefined
            ? signal?.aborted
              ? notRunResult()
              : { status: "denied", reason: "policy" }
            : {
                status: "failed",
                operation: "plugin-tool",
                reason: failure,
                trust: "untrusted",
              },
    };
  } catch (error) {
    const reason = failureReason(journal, error);
    // Only a call that was handed to the plugin may have run; anything earlier provably did not.
    await retainFailure?.(invoked ? "unknown" : "failed", reason);
    if (invoked)
      return {
        result: { status: "reconcile", reason: "outcome-unknown", diagnostic: reason },
        reconcile: true,
      };
    try {
      await journal?.recordResult(scope, call.callId, "failed");
    } catch {
      // Without a recorded intent there is nothing to settle.
    }
    return {
      result: { status: "failed", operation: "plugin-tool", reason, trust: "untrusted" },
    };
  }
}

// The plugin host takes six invocations at once; one is left for the rest of the process.
const SLOTS = 5;

function dispatchSignal() {
  let dispatch!: () => void;
  const dispatched = new Promise<void>((resolve) => (dispatch = resolve));
  return { dispatched, dispatch };
}

/** Subagent calls of one reply: they run at the same time and are answered in call order. */
export class ParallelPluginCalls {
  readonly #pending: { readonly callId: string; readonly outcome: Promise<PluginCallOutcome> }[] =
    [];
  // Approvals stay in call order, so a grant given to one call covers the ones after it.
  #approved: Promise<unknown> = Promise.resolve();
  readonly #running = new Set<Promise<unknown>>();

  get size(): number {
    return this.#pending.length;
  }

  async start(
    callId: string,
    signal: AbortSignal | undefined,
    run: (onDispatched: () => void) => Promise<PluginCallOutcome>,
  ): Promise<void> {
    await this.#approved;
    const stopped = (): boolean => signal?.aborted === true;
    const stop = new Promise<void>((resolve) =>
      signal?.addEventListener("abort", () => resolve(), { once: true }),
    );
    while (!stopped() && this.#running.size >= SLOTS) await Promise.race([stop, ...this.#running]);
    if (stopped()) {
      this.#pending.push({ callId, outcome: Promise.resolve({ result: notRunResult() }) });
      return;
    }
    const { dispatched, dispatch } = dispatchSignal();
    const outcome = run(dispatch);
    const running: Promise<unknown> = outcome
      .catch(() => undefined)
      .finally(() => this.#running.delete(running));
    this.#running.add(running);
    // A failure is read when the call's turn comes; until then it must not go unhandled.
    this.#approved = Promise.race([dispatched, running]);
    this.#pending.push({ callId, outcome });
  }

  /** Hands every result to `push` in call order; true when one of them needs reconciliation. */
  async drain(
    push: (callId: string, result: NonNullable<PluginCallOutcome["result"]>) => void,
  ): Promise<boolean> {
    let reconcile = false;
    for (const { callId, outcome } of this.#pending) {
      const settled = await outcome.catch((): PluginCallOutcome => ({ reconcile: true }));
      if (settled.result) push(callId, settled.result);
      reconcile ||= settled.reconcile === true;
    }
    this.#pending.length = 0;
    return reconcile;
  }

  /** Resolves once nothing is still running. */
  async settled(): Promise<void> {
    await Promise.allSettled(this.#pending.map((entry) => entry.outcome));
  }
}

export function failureReason(journal: Journal | undefined, cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const redacted = builtinRedact(raw);
  const text = runToolsFor(journal)?.redactor.text("transcript", redacted) ?? redacted;
  return clip(text.trim(), 300) || "The tool call failed";
}

/** Cuts at the last word boundary within `max` characters and marks the cut with an ellipsis. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const space = head.search(/\s\S*$/u);
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** Not run because the user stopped the task; distinct from a policy denial. */
export function notRunResult(): McpToolResult {
  return Object.freeze({ status: "denied", reason: "stopped" });
}
