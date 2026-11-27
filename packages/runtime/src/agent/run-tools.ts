import { basename } from "node:path";
import type { ActivityEvent, ToolOutcome } from "../../../protocol/src/event-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { Redactor } from "../redaction/redactor.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { HarSources } from "../tools/har/tool.ts";
import {
  applyTodoOperation,
  summarizeTodos,
  type TodoStore,
  type TodoArguments,
} from "../tools/todo.ts";
import { AskBroker } from "../tools/ask.ts";
import { JobManager, type JobLimits } from "../commands/jobs.ts";

export type ActivitySink = (event: ActivityEvent) => void;

export const DEFAULT_TOOL_HEARTBEAT_MS = 2_000;
const MAX_INTENT_CHARS = 200;

export interface RunToolsOptions {
  readonly todos: TodoStore;
  /** Interval between `tool.elapsed` events for a running tool; 0 disables heartbeats. */
  readonly heartbeatMs?: number;
  readonly redactor?: Redactor;
  /** Caps on background commands; defaults suit a person at a keyboard. */
  readonly jobs?: Partial<JobLimits>;
}

/** What a tool call in flight is: its kind, and for a package tool which one with its arguments. */
export interface InFlightCall {
  readonly kind: string;
  readonly plugin?: { readonly packageId: string; readonly contributionId: string };
  readonly arguments?: Readonly<Record<string, unknown>>;
}

/** Key of `RunTools.inFlight`: the submission and the call within it. */
export const inFlightKey = (submissionId: string, callId: string): string =>
  JSON.stringify([submissionId, callId]);

/** Runtime-owned services the tool loop reads per journal; set once at startup. */
export class RunTools {
  readonly todos: TodoStore;
  readonly heartbeatMs: number;
  /** Masks what leaves a tool call as activity; the call itself always runs with the real values. */
  readonly redactor: Redactor;
  /** HAR captures the user attached, queried by the `har` tool; secrets are masked before the model sees them. */
  readonly hars: HarSources;
  /** Questions the model asked the person; the service delivers their answers here. */
  readonly asks = new AskBroker();
  /** Commands the model started in the background; they belong to one session each. */
  readonly jobs: JobManager;
  readonly #sinks = new Map<string, ActivitySink>();
  /** Calls announced but not settled, so the transcript can name a tool call that has no outcome yet. */
  readonly inFlight = new Map<string, InFlightCall>();

  constructor(options: RunToolsOptions) {
    this.todos = options.todos;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_TOOL_HEARTBEAT_MS;
    this.redactor = options.redactor ?? new Redactor();
    this.jobs = new JobManager(options.jobs);
    this.hars = new HarSources((text) => this.redactor.text("transcript", builtinRedact(text)));
    if (!Number.isSafeInteger(this.heartbeatMs) || this.heartbeatMs < 0)
      throw new RangeError("heartbeatMs must be a non-negative integer");
  }

  /** Routes the activity of one submission to a client stream until the returned release runs. */
  bind(scope: JournalScope, sink: ActivitySink): () => void {
    const key = JSON.stringify([scope.clientId, scope.submissionId]);
    this.#sinks.set(key, sink);
    return () => {
      if (this.#sinks.get(key) === sink) this.#sinks.delete(key);
    };
  }

  sinkFor(scope: JournalScope): ActivitySink | undefined {
    return this.#sinks.get(JSON.stringify([scope.clientId, scope.submissionId]));
  }
}

const registry = new WeakMap<Journal, RunTools>();

export function configureRunTools(journal: Journal, tools: RunTools): void {
  registry.set(journal, tools);
}

export function runToolsFor(journal: Journal | undefined): RunTools | undefined {
  return journal && registry.get(journal);
}

/** Intents the model gave, by call id, for each validated batch. */
const batchIntents = new WeakMap<readonly object[], ReadonlyMap<string, string>>();

/** Normalizes model-provided intent text; blank or non-string means none was given. */
export function cleanIntent(raw: ControlValue | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  return raw.replace(/\s+/gu, " ").trim().slice(0, MAX_INTENT_CHARS) || undefined;
}

export function rememberBatchIntents(
  calls: readonly object[],
  intents: ReadonlyMap<string, string>,
): void {
  if (intents.size > 0) batchIntents.set(calls, intents);
}

export function batchIntentsOf(calls: readonly object[]): ReadonlyMap<string, string> | undefined {
  return batchIntents.get(calls);
}

interface IntentSubject {
  readonly kind: string;
  readonly path?: string;
  readonly query?: string;
  readonly executable?: string;
  readonly argv?: readonly string[];
  readonly background?: boolean;
  readonly skillId?: string;
  readonly alias?: string;
  readonly binding?: {
    readonly alias?: string;
    readonly plugin?: {
      readonly key: { readonly packageId: string; readonly contributionId: string };
    };
  };
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly input?: { readonly query?: string };
  readonly args?: {
    readonly op?: string;
    readonly question?: string;
    readonly until?: string;
  };
}

const clip = (value: string): string => (value.length > 80 ? `${value.slice(0, 79)}…` : value);

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** A package tool by its package and tool names, never the model-facing alias, with its role and task when it has them. */
function pluginIntent(
  key: { readonly packageId: string; readonly contributionId: string },
  args: Readonly<Record<string, unknown>> = {},
): string {
  const [role, task] = [text(args["role"]), text(args["task"])];
  const name = `${key.packageId} ${key.contributionId.replace(/-tool$/u, "")}`;
  return clip(`Call ${name}${role === "" ? "" : ` (${role})`}${task === "" ? "" : `: ${task}`}`);
}

/** Verb plus target for a call the model gave no intent for. */
export function derivedIntent(call: IntentSubject): string {
  switch (call.kind) {
    case "read":
      return `Read ${call.path}`;
    case "search":
      return `Search ${call.path} for "${clip(call.query ?? "")}"`;
    case "workspace-search":
      return `Search the workspace for "${clip(call.input?.query ?? "")}"`;
    case "edit":
      return `Edit ${call.path}`;
    case "write":
      return `Write ${call.path}`;
    case "command":
      return `Run ${clip([basename(call.executable ?? ""), ...(call.argv ?? [])].join(" "))}${call.background === true ? " in the background" : ""}`;
    case "skill-resource":
      return `Read skill resource ${call.skillId}/${call.path}`;
    case "mcp-tool":
      return call.binding?.plugin === undefined
        ? `Call ${call.binding?.alias ?? "tool"}`
        : pluginIntent(call.binding.plugin.key, call.arguments);
    case "todo":
      return `Update the todo list (${call.args?.op})`;
    case "har":
      return `Inspect the HAR capture (${call.args?.op})`;
    case "ask":
      return `Ask you: ${clip(call.args?.question ?? "")}`;
    case "wait":
      return "Wait for background jobs";
    default:
      return `Run ${call.kind}`;
  }
}

type ToolResultLike = { readonly status: string; readonly reason?: string };

function outcomeOf(result: ToolResultLike): ToolOutcome {
  if (result.status === "completed" || result.status === "started") return "completed";
  if (result.status === "denied") return result.reason === "stopped" ? "stopped" : "denied";
  return "failed";
}

interface RunningTool {
  readonly startedAt: number;
  readonly timer: NodeJS.Timeout | undefined;
}

/**
 * Emits the activity of one tool batch. `results` is the array the batch pushes outcomes into, so
 * every settled call is closed exactly once whichever path produced its result.
 */
export class BatchActivity {
  readonly results: { callId: string; result: ToolResultLike }[] & object;
  readonly #sink: ActivitySink;
  readonly #scope: JournalScope;
  readonly #heartbeatMs: number;
  readonly #redactor: Redactor;
  readonly #running = new Map<string, RunningTool>();
  readonly #tools = new Map<string, string>();
  readonly #inFlight: Map<string, InFlightCall>;

  constructor(tools: RunTools, scope: JournalScope, sink: ActivitySink) {
    this.#sink = sink;
    this.#scope = scope;
    this.#heartbeatMs = tools.heartbeatMs;
    this.#redactor = tools.redactor;
    this.#inFlight = tools.inFlight;
    const results: { callId: string; result: ToolResultLike }[] = [];
    const push = results.push.bind(results);
    results.push = (...items) => {
      for (const item of items) this.finish(item.callId, item.result);
      return push(...items);
    };
    this.results = results;
  }

  #ids(callId: string) {
    return { clientId: this.#scope.clientId, submissionId: this.#scope.submissionId, callId };
  }

  intent(callId: string, call: IntentSubject, given: string | undefined): void {
    this.#tools.set(callId, call.kind);
    const plugin = call.binding?.plugin?.key;
    this.#inFlight.set(inFlightKey(this.#scope.submissionId, callId), {
      kind: call.kind,
      ...(plugin === undefined ? {} : { plugin, arguments: call.arguments ?? {} }),
    });
    this.#sink({
      kind: "run.intent",
      ...this.#ids(callId),
      text: this.#redactor.text("transcript", given ?? derivedIntent(call)),
      source: given === undefined ? "derived" : "model",
    });
  }

  start(callId: string, timeoutMs: number | null): void {
    if (this.#running.has(callId)) return;
    const startedAt = Date.now();
    const tool = this.#tools.get(callId) ?? "tool";
    this.#sink({ kind: "tool.started", ...this.#ids(callId), tool, startedAt, timeoutMs });
    const timer =
      this.#heartbeatMs > 0
        ? setInterval(
            () =>
              this.#sink({
                kind: "tool.elapsed",
                ...this.#ids(callId),
                elapsedMs: Date.now() - startedAt,
              }),
            this.#heartbeatMs,
          )
        : undefined;
    timer?.unref();
    this.#running.set(callId, { startedAt, timer });
  }

  finish(callId: string, result: ToolResultLike): void {
    // A call refused before it started still gets a closed started/finished pair.
    this.start(callId, null);
    const running = this.#running.get(callId);
    if (!running) return;
    clearInterval(running.timer);
    this.#running.delete(callId);
    this.#inFlight.delete(inFlightKey(this.#scope.submissionId, callId));
    this.#sink({
      kind: "tool.finished",
      ...this.#ids(callId),
      elapsedMs: Date.now() - running.startedAt,
      outcome: outcomeOf(result),
    });
  }

  /** Stops heartbeats for calls that never settled (the batch threw or reconciles). */
  close(): void {
    for (const running of this.#running.values()) clearInterval(running.timer);
    this.#running.clear();
    for (const callId of this.#tools.keys())
      this.#inFlight.delete(inFlightKey(this.#scope.submissionId, callId));
  }
}

export type TodoToolResult =
  | {
      readonly status: "completed";
      readonly operation: "todo";
      readonly value: ControlObject;
    }
  | {
      readonly status: "failed";
      readonly operation: "todo";
      readonly reason: "invalid-operation";
      readonly errors: readonly string[];
    }
  | { readonly status: "denied"; readonly reason: "policy" | "stopped" }
  | { readonly status: "reconcile"; readonly reason: "outcome-unknown" | "prior-effect" };

/** Runs one todo call: journaled as an effect, validated, then persisted and announced. */
export async function executeTodo(input: {
  readonly journal: Journal | undefined;
  readonly scope: JournalScope;
  readonly sessionKey: string;
  readonly callId: string;
  readonly args: TodoArguments;
  readonly sink: ActivitySink | undefined;
}): Promise<TodoToolResult> {
  const tools = runToolsFor(input.journal);
  if (!input.journal || !tools) return { status: "denied", reason: "policy" };
  const operation = { kind: "todo", ...(input.args as unknown as ControlObject) };
  const intent = await input.journal.recordIntent(input.scope, input.callId, operation);
  if (!intent.created) return { status: "reconcile", reason: "prior-effect" };
  const check = applyTodoOperation(tools.todos.read(input.sessionKey), input.args);
  if (!check.ok) {
    // The refusal is journaled as a cancelled effect: nothing changed, and the model sees why.
    const refused = await input.journal.recordResult(input.scope, input.callId, "cancelled");
    if (!refused.created) return { status: "reconcile", reason: "prior-effect" };
    return {
      status: "failed",
      operation: "todo",
      reason: "invalid-operation",
      errors: check.errors,
    };
  }
  const applied = tools.todos.apply(input.sessionKey, input.args);
  if (!applied.ok) return { status: "reconcile", reason: "outcome-unknown" };
  const settled = await input.journal.recordResult(input.scope, input.callId, "completed");
  if (!settled.created) return { status: "reconcile", reason: "prior-effect" };
  input.sink?.({ kind: "todo.updated", phases: applied.phases });
  return {
    status: "completed",
    operation: "todo",
    value: {
      summary: summarizeTodos(applied.phases),
      phases: applied.phases.map((phase) => ({
        name: phase.name,
        items: phase.items.map((item) => ({ content: item.content, status: item.status })),
      })),
    },
  };
}
