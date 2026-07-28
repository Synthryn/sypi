# jardopi-tool-pair-guard

Strips orphan tool-result messages. A `context` hook that drops any `toolResult` message whose `toolCallId` has no matching assistant `toolCall`, since providers reject a tool result with no originating tool call (a 400), and compaction or session-tree edits can leave such orphans behind. The pairing logic (`collectToolCallIds`, `stripOrphans`) is pure and returns a patch only when something was actually removed, so it is a no-op on healthy contexts. No tool, no core deps, no state. Built as a cheap defensive backstop against compaction/tree orphans.
