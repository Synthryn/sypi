import { randomUUID } from "node:crypto";
import type { ActivityEvent, EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { AskBroker, AskArguments } from "./ask.ts";

/** Seconds a dialog without its own timeout waits. */
export const DIALOG_DEFAULT_SECONDS = 120;

/** What a dialog is asked as: the host's question card with the asker named, never the model's words. */
export function dialogArguments(spec: PluginHostDialogAsk): AskArguments {
  const confirm = spec.confirmLabel ?? "Yes";
  const decline = spec.declineLabel ?? "No";
  const question = spec.message ? `${spec.title}\n${spec.message}` : spec.title;
  const timeoutSeconds = spec.timeoutSeconds ?? DIALOG_DEFAULT_SECONDS;
  if (spec.dialog === "input")
    return { question, mode: "text", options: [], recommended: [], timeoutSeconds };
  if (spec.dialog === "confirm")
    return {
      question,
      mode: "single",
      options: [
        { label: confirm, description: null },
        { label: decline, description: null },
      ],
      // A timeout declines.
      recommended: [decline],
      timeoutSeconds,
    };
  return {
    question,
    mode: spec.multiple === true ? "multiple" : "single",
    options: (spec.options ?? []).map((option) => ({
      label: option.label,
      description: option.description ?? null,
    })),
    recommended: [],
    timeoutSeconds,
  };
}

/**
 * Puts one dialog to the attached person and waits. `cancelled` when `signal` aborts first. Without an
 * interactive client nothing is shown and the outcome is `unavailable`.
 */
export async function askDialog(input: {
  readonly broker: AskBroker;
  readonly sink: (event: ActivityEvent) => void;
  readonly identity: EventHistoryIdentity;
  /** Names the asker on the card, e.g. a plugin or MCP server id and where it comes from. */
  readonly origin: { readonly id: string; readonly origin: string };
  readonly spec: PluginHostDialogAsk;
  readonly signal?: AbortSignal;
  /** The host's own prompts only: a timeout answers nothing, so the card shows no countdown to an answer. */
  readonly timeoutAnswersNothing?: true;
}): Promise<PluginHostDialogValue | "cancelled"> {
  const { broker, spec } = input;
  if (!broker.attached()) return { outcome: "unavailable", selected: [], text: null };
  const args = dialogArguments(spec);
  const result = await broker.ask({
    sink: input.sink,
    scope: {
      identity: input.identity,
      clientId: `dialog:${input.origin.id}`,
      submissionId: randomUUID(),
    },
    callId: `dialog-${randomUUID()}`,
    args,
    origin: input.origin,
    ...(input.timeoutAnswersNothing ? { timeoutAnswersNothing: true } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (result === "cancelled") return "cancelled";
  const value = { selected: result.selected, text: result.text };
  const { outcome } = result;
  if (spec.dialog !== "confirm") return { outcome, ...value };
  const confirmLabel = spec.confirmLabel ?? "Yes";
  return {
    outcome,
    ...value,
    confirmed: outcome === "answered" && result.selected[0] === confirmLabel,
  };
}
