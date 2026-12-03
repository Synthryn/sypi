import type { PluginHostObserveParams } from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { Outcome } from "./auto-recall.ts";
import type { Port } from "./recall.ts";

/** Ids of notes saved by auto-retain; these, and only these, are evicted to make room. */
export const AUTO_PREFIX = "auto-";
/** The store holds at most this many records. */
const STORE_RECORDS = 128;
const MAX_SESSIONS = 64;
const fits = () => true;
const MAX_INSTRUCTIONS = 128;
const USER_CHARS = 160;
const ASSISTANT_CHARS = 240;
const LEARN =
  'If this task taught you a durable lesson (a convention, a gotcha, a preference), save it with the memory.write tool as one short note (source "auto-learn") before you finish; otherwise do not mention memory.';

const clip = (text: string, limit: number) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

/**
 * The two opt-in habits that write memory without being asked: `autoLearn` asks the agent, in an
 * instruction on each request, to save a lesson before it finishes; `autoRetain` saves a short note after each finished
 * turn. Both are off by default; retained notes carry the `auto-` id prefix so the store's 128
 * records never make room by evicting a note the user or the agent saved on purpose.
 */
export class AutoMemory {
  private readonly last = new Map<string, { user: string; assistant: string }>();
  constructor(private readonly port: Port) {}

  /** `model.before_request`: the auto-learn instruction, added after whatever recall added. */
  async learn(
    occurrenceId: string,
    input: PluginTransformInput,
    outcome: Outcome,
  ): Promise<Outcome> {
    try {
      if (input.phase !== "model.before_request" || input.run.kind !== "root") return outcome;
      const have = outcome.status === "replaced" ? outcome.value.instructions : input.instructions;
      if (have.length >= MAX_INSTRUCTIONS) return outcome;
      const config = await this.port.settings(occurrenceId, input.scope);
      return config.autoLearn
        ? { status: "replaced", value: { instructions: [...have, LEARN] } }
        : outcome;
    } catch {
      return outcome;
    }
  }

  /** `message.committed` keeps the turn's text; `run.settled` saves the note when the turn finished. */
  async observe(params: PluginHostObserveParams): Promise<void> {
    const { event, origin, occurrenceId } = params;
    if (origin.profileId !== this.port.instance.profileId || event.context.kind !== "operation")
      return;
    const { scope } = event.context;
    if (event.phase === "message.committed") {
      if (!event.message) return;
      const kept = this.last.get(scope.sessionId) ?? { user: "", assistant: "" };
      kept[event.message.role] = event.message.text;
      this.last.delete(scope.sessionId);
      this.last.set(scope.sessionId, kept);
      for (const old of [...this.last.keys()].slice(0, -MAX_SESSIONS)) this.last.delete(old);
      return;
    }
    const turn = this.last.get(scope.sessionId);
    this.last.delete(scope.sessionId);
    if (event.phase !== "run.settled" || event.outcome !== "completed" || !turn?.assistant) return;
    const config = await this.port.settings(occurrenceId, scope);
    if (!config.autoRetain) return;
    const { records } = await this.port.load(occurrenceId);
    const notes = records
      .filter((record) => record.id.startsWith(AUTO_PREFIX))
      .toSorted((a, b) => (a.writtenBy.writtenAt ?? 0) - (b.writtenBy.writtenAt ?? 0));
    const drop = Math.max(
      notes.length + 1 - config.autoRetainMax,
      records.length + 1 - STORE_RECORDS,
      0,
    );
    // A store full of the user's own notes gets no automatic note rather than losing one.
    if (drop > notes.length) return;
    for (const note of notes.slice(0, drop))
      await this.port.remove(occurrenceId, scope, note.id, fits);
    await this.port.write(
      occurrenceId,
      scope,
      {
        id: `${AUTO_PREFIX}${Date.now().toString(36)}-${scope.runId.slice(0, 8)}`,
        text: `Asked: ${clip(turn.user, USER_CHARS)} Done: ${clip(turn.assistant, ASSISTANT_CHARS)}`,
        source: "auto-retain",
      },
      fits,
    );
  }
}
