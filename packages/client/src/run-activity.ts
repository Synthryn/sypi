import type { ActivityEvent, TodoPhase, ToolOutcome } from "../../protocol/src/event-contract.ts";

export interface ToolActivity {
  readonly callId: string;
  readonly tool: string;
  readonly startedAt: number;
  readonly timeoutMs: number | null;
  readonly elapsedMs: number;
  /** Null while the tool is still running. */
  readonly outcome: ToolOutcome | null;
}

export interface RunActivityView {
  readonly todos: readonly TodoPhase[];
  /** The most recent intent line, shown while its tool runs. */
  readonly intent: { readonly callId: string; readonly text: string } | null;
  /** Tools of the current run in start order, oldest first. */
  readonly tools: readonly ToolActivity[];
}

export const EMPTY_RUN_ACTIVITY: RunActivityView = { todos: [], intent: null, tools: [] };

const MAX_TOOLS = 64;

function withTool(
  view: RunActivityView,
  callId: string,
  update: (tool: ToolActivity) => ToolActivity,
): RunActivityView {
  return {
    ...view,
    tools: view.tools.map((tool) => (tool.callId === callId ? update(tool) : tool)),
  };
}

/** Folds one activity event into the view; unknown calls are ignored rather than invented. */
export function applyActivity(view: RunActivityView, event: ActivityEvent): RunActivityView {
  switch (event.kind) {
    case "todo.updated":
      return { ...view, todos: event.phases };
    case "run.intent":
      return { ...view, intent: { callId: event.callId, text: event.text } };
    case "tool.started":
      return {
        ...view,
        tools: [
          ...view.tools,
          {
            callId: event.callId,
            tool: event.tool,
            startedAt: event.startedAt,
            timeoutMs: event.timeoutMs,
            elapsedMs: 0,
            outcome: null,
          },
        ].slice(-MAX_TOOLS),
      };
    case "tool.elapsed":
      return withTool(view, event.callId, (tool) => ({ ...tool, elapsedMs: event.elapsedMs }));
    case "tool.finished":
      return withTool(view, event.callId, (tool) => ({
        ...tool,
        elapsedMs: event.elapsedMs,
        outcome: event.outcome,
      }));
  }
}
