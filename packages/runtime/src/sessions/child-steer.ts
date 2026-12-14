import { AddressError } from "../addresses/types.ts";
import type { AgentInbox } from "../addresses/kinds-session.ts";
import { EffectRefusal } from "../plugins/effects.ts";
import type { ChildEntry, ChildWorkOwnerOptions, Family } from "./child-work-types.ts";

/**
 * A person's message to one child, by its run ID: a live child reads it at its next step and a
 * queued one when it starts. Never interrupts the running request and never revives a finished
 * child (the person presses Revive for that).
 */
export function steerChild(
  input: ChildWorkOwnerOptions,
  found: { family: Family; entry: ChildEntry } | undefined,
  childRunId: string,
  text: string,
): { delivery: "delivered" | "queued" } {
  if (!found) throw new EffectRefusal("stale-scope", "that agent is not kept any more");
  const { family, entry } = found;
  if (entry.snapshot.lifecycle === "terminal")
    throw new EffectRefusal(
      "revision-conflict",
      "that agent has finished; Revive it to send a message",
    );
  if (entry.snapshot.lifecycle === "stopping" || entry.controller.signal.aborted)
    throw new EffectRefusal("revision-conflict", "that agent is stopping");
  const refused = input.postFromPerson?.(
    family.parent.admission.scope.identity.sessionId,
    childRunId,
    text,
  );
  if (refused !== true)
    throw new EffectRefusal("unavailable", refused ?? "the message could not be delivered");
  return { delivery: entry.snapshot.lifecycle === "queued" ? "queued" : "delivered" };
}

/**
 * The port that leaves a person's message in a child's inbox: sent as "the person", counted under
 * the person's own identity so it never uses up the limits of the agent that started the child.
 */
export function personPoster(
  inbox: AgentInbox,
): NonNullable<ChildWorkOwnerOptions["postFromPerson"]> {
  return (sessionId, childRunId, text) => {
    try {
      inbox.post(childRunId, "the person", text, false, `@user:${sessionId}`);
      return true;
    } catch (error) {
      if (error instanceof AddressError) return error.message;
      throw error;
    }
  };
}
