import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { ContextUsage } from "./extensions/types.ts";
import { contextFillPercent } from "./context-fill.ts";
import { pruneStaleToolOutput } from "./context-prune.ts";

export const COMPACTION_NUDGE_PERCENT = 85;
export const COMPACTION_NUDGE_TYPE = "sypi.compaction.nudge";
export const COMPACTION_NUDGE_TEXT =
  "Context is ~85% full. Compacting now is recommended but not required — it's " +
  "your call based on where the task stands. At a natural stopping point (between " +
  'tasks, after a step) call `compact` (op:"request_condensation") to ' +
  "summarize-from-here so nothing in-flight is clipped. Ignore this if you're " +
  "mid-task; a hard backstop compacts automatically if it fills further.";

export interface ContextTurnPolicyInput {
  readonly messages: readonly AgentMessage[];
  readonly usage: ContextUsage | undefined;
  readonly cutPercent: number;
  readonly truncateToolResults: boolean;
  readonly compactionPending: boolean;
  readonly nudge: () => Promise<void>;
}

/** Session-owned, stateful context admission policy. */
export class ContextTurnPolicy {
  private nudged = false;

  async apply(input: ContextTurnPolicyInput): Promise<AgentMessage[]> {
    const percent = contextFillPercent(input.usage);
    if (percent === undefined || percent < COMPACTION_NUDGE_PERCENT) {
      this.nudged = false;
    } else if (percent < input.cutPercent && !this.nudged && !input.compactionPending) {
      this.nudged = true;
      await input.nudge();
    }
    return input.truncateToolResults ? pruneStaleToolOutput(input.messages) : [...input.messages];
  }

  reset(): void {
    this.nudged = false;
  }
}
