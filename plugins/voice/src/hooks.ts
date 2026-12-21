import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };

const UNCHANGED: Outcome = { status: "unchanged" };

interface Dependencies {
  record(sessionId: string, messages: readonly { role: string; text: string }[]): void;
  /** The reply instruction when replies are spoken automatically for this session, else undefined. */
  instruction(occurrenceId: string, input: PluginTransformInput): Promise<string | undefined>;
}

/**
 * The two request hooks. They never fail a request: anything unexpected leaves it unchanged. One
 * remembers the replies it sees; the other adds one short instruction while replies are spoken.
 */
export async function handle(
  deps: Dependencies,
  occurrenceId: string,
  input: PluginTransformInput,
): Promise<Outcome> {
  try {
    if (input.run.kind !== "root") return UNCHANGED;
    if (input.phase === "message.before_request") {
      deps.record(input.scope.sessionId, input.messages);
      return UNCHANGED;
    }
    if (input.phase !== "model.before_request" || input.instructions.length >= 128)
      return UNCHANGED;
    const instruction = await deps.instruction(occurrenceId, input);
    return instruction === undefined
      ? UNCHANGED
      : { status: "replaced", value: { instructions: [...input.instructions, instruction] } };
  } catch {
    return UNCHANGED;
  }
}
