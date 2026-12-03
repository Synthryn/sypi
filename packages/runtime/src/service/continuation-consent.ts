import { randomUUID } from "node:crypto";
import type { ActivityEvent, EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import {
  armContinuationAllowance,
  beginContinuationRequest,
  parseContinuationRequest,
} from "../plugins/continuation-allowance.ts";
import type { JournalScope } from "../storage/journal.ts";
import type { AskBroker } from "../tools/ask.ts";

const ALLOW = "Allow";
const DENY = "Deny";
/** An unanswered prompt counts as Deny after this long. */
const PROMPT_SECONDS = 600;
const compact = (value: number) => value.toLocaleString("en-US");

/**
 * Puts a package's request to keep working to the person, in the host's own words, and arms the
 * allowance only on Allow. `answer` is what a command returned. The prompt is withdrawn when the
 * runtime aborts any controller in `prompts`; it never rejects.
 */
export async function askContinuationConsent(input: {
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly from: { readonly origin: string; readonly id: string };
  /** Open prompts and the session each belongs to, so Stop (one session) or stop-all/shutdown can withdraw them. */
  readonly prompts: Map<AbortController, EventHistoryIdentity>;
  readonly answer: PluginHostJson | undefined;
  /** The command was run by the person (not by the runtime's wake service or an automatic client call). */
  readonly interactive: boolean;
  /** The package holds `run.continue` in this profile. */
  readonly holdsCapability: boolean;
  readonly asks: AskBroker;
  readonly sink: (event: ActivityEvent) => void;
  /** A visible line in the transcript. */
  readonly note: (text: string) => void;
}): Promise<"armed" | "denied" | "refused" | "none"> {
  const { scope, from, note } = input;
  const request = parseContinuationRequest(input.answer);
  if (!request) return "none";
  const refuse = (why: string) => {
    note(`${from.id} asked to keep working, but ${why}; nothing was allowed`);
    return "refused" as const;
  };
  if (!input.interactive) return refuse("the request did not come from a command you ran");
  if (!input.holdsCapability) return refuse("it does not hold the run.continue permission");
  const begun = beginContinuationRequest(scope.identity);
  if ("refused" in begun) return refuse(begun.refused);
  const withdraw = new AbortController();
  input.prompts.set(withdraw, scope.identity);
  try {
    const answer = await input.asks.ask({
      sink: input.sink,
      scope,
      callId: `allowance-${randomUUID()}`,
      args: {
        question: `Allow ${from.id} (${from.origin}) to keep working up to ${request.turns} turns / ${compact(request.tokens)} tokens in this session?`,
        mode: "single",
        options: [
          { label: DENY, description: null },
          { label: ALLOW, description: "Only this session, and only until you press Stop." },
        ],
        recommended: [DENY],
        timeoutSeconds: PROMPT_SECONDS,
      },
      signal: withdraw.signal,
      // A pending question names its origin by exactly id and origin; the package identity carries more.
      origin: { id: from.id, origin: from.origin },
    });
    const allowed =
      answer !== "cancelled" && answer.outcome === "answered" && answer.selected[0] === ALLOW;
    if (!allowed) {
      if (answer !== "cancelled") note(`${from.id} was not allowed to keep working`);
      return "denied";
    }
    return armContinuationAllowance(scope.identity, input.profileId, from, request)
      ? "armed"
      : refuse("a turn started using another allowance meanwhile");
  } catch {
    return refuse("the question could not be put to you");
  } finally {
    input.prompts.delete(withdraw);
    begun.end();
  }
}
