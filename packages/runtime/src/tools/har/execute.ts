import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import type { OriginalStore } from "../../artifacts/originals.ts";
import type { Journal, JournalScope } from "../../storage/journal.ts";
import type { HarArguments, HarSources, HarToolResult } from "./tool.ts";

export type HarCallResult =
  | HarToolResult
  | { readonly status: "denied"; readonly reason: "policy" }
  | { readonly status: "reconcile"; readonly reason: "prior-effect" | "result-unavailable" };

/** The journaled form of a call: stable keys, so the retained original can be matched to its effect. */
export function harOperation(args: HarArguments): ControlObject {
  return {
    kind: "har",
    op: args.op,
    source: args.source ?? null,
    filter: { ...args.filter },
    limit: args.limit ?? null,
    index: args.index ?? null,
    part: args.part,
    maxBytes: args.maxBytes ?? null,
  };
}

/**
 * Runs one `har` call as a journaled effect and keeps what it returned as the call's original, so
 * the saved transcript can show the card again. Nothing here touches a file or the network.
 */
export async function executeHar(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly originals: OriginalStore | undefined;
  readonly sources: HarSources;
  readonly callId: string;
  readonly args: HarArguments;
}): Promise<HarCallResult> {
  const operation = harOperation(input.args);
  const intent = await input.journal.recordIntent(input.scope, input.callId, operation);
  if (!intent.created) return { status: "reconcile", reason: "prior-effect" };
  const result = input.sources.execute(input.scope.identity.sessionId, input.args);
  if (result.status === "completed" && input.originals && intent.effect) {
    try {
      await input.originals.capture(intent.effect, {
        operation,
        result: { status: "completed", operation: "har", value: result.value as ControlValue },
      });
    } catch {
      // The card is a convenience; a result too large to keep still reaches the model.
    }
  }
  const settled = await input.journal.recordResult(
    input.scope,
    input.callId,
    result.status === "completed" ? "completed" : "cancelled",
  );
  return settled.created ? result : { status: "reconcile", reason: "prior-effect" };
}
