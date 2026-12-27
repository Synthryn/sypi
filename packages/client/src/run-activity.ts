import type {
  ActivityEvent,
  AskMode,
  AskOption,
  JobStatus,
  SettingChange,
  TodoPhase,
  ToolOutcome,
} from "../../protocol/src/event-contract.ts";

/** A question the model asked that nobody has answered yet. */
export interface AskActivity {
  readonly askId: string;
  readonly callId: string;
  readonly mode: AskMode;
  readonly question: string;
  readonly options: readonly AskOption[];
  readonly recommended: readonly string[];
  readonly deadline: number | null;
  /** Set when a timeout answers nothing: the asker asks again later. */
  readonly timeoutAnswersNothing?: true;
  /** Set when the host asks on a package's behalf; absent for the model's own questions. */
  readonly origin?: { readonly id: string; readonly origin: string };
  /** Set when the agent proposed a settings change: the card shows exactly this change. */
  readonly change?: SettingChange;
}

/** A background command, as of its latest `job.updated`. */
export interface JobActivity {
  readonly jobId: string;
  readonly callId: string;
  readonly label: string;
  readonly status: JobStatus;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly outputBytes: number;
  readonly tail: string;
}

interface ToolActivity {
  readonly callId: string;
  readonly tool: string;
  readonly startedAt: number;
  readonly timeoutMs: number | null;
  readonly elapsedMs: number;
  readonly tail?: string;
  /** Null while the tool is still running. */
  readonly outcome: ToolOutcome | null;
}

export interface RunActivityView {
  readonly todos: readonly TodoPhase[];
  /** The most recent intent line, shown while its tool runs. */
  readonly intent: { readonly callId: string; readonly text: string } | null;
  /** Tools of the current run in start order, oldest first. */
  readonly tools: readonly ToolActivity[];
  /** Questions waiting for the person, oldest first; an answered, skipped or timed-out one leaves. */
  readonly asks: readonly AskActivity[];
  /** Background commands, oldest first; an ended job stays until the runtime forgets it. */
  readonly jobs: readonly JobActivity[];
}

export const EMPTY_RUN_ACTIVITY: RunActivityView = {
  todos: [],
  intent: null,
  tools: [],
  asks: [],
  jobs: [],
};

const MAX_TOOLS = 64;
const MAX_JOBS = 64;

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
    case "ask.requested": {
      const ask: AskActivity = {
        askId: event.askId,
        callId: event.callId,
        mode: event.mode,
        question: event.question,
        options: event.options,
        recommended: event.recommended,
        deadline: event.deadline,
        ...(event.timeoutAnswersNothing ? { timeoutAnswersNothing: true } : {}),
        ...(event.origin ? { origin: event.origin } : {}),
        ...(event.change ? { change: event.change } : {}),
      };
      return { ...view, asks: [...view.asks.filter((a) => a.askId !== ask.askId), ask] };
    }
    case "ask.resolved":
      return { ...view, asks: view.asks.filter((ask) => ask.askId !== event.askId) };
    case "job.updated": {
      const { kind: _kind, clientId: _client, submissionId: _submission, ...job } = event;
      const known = view.jobs.some((entry) => entry.jobId === job.jobId);
      return {
        ...view,
        jobs: (known
          ? view.jobs.map((entry) => (entry.jobId === job.jobId ? job : entry))
          : [...view.jobs, job]
        ).slice(-MAX_JOBS),
      };
    }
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
      return withTool(view, event.callId, (tool) => ({
        ...tool,
        elapsedMs: event.elapsedMs,
        ...(event.tail === undefined ? {} : { tail: event.tail }),
      }));
    case "tool.finished":
      return withTool(view, event.callId, (tool) => ({
        ...tool,
        elapsedMs: event.elapsedMs,
        outcome: event.outcome,
      }));
  }
}
