import { AddressServices } from "../addresses/services.ts";
import { basename } from "node:path";
import type { ActivityEvent, ToolOutcome } from "../../../protocol/src/event-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import type { RefusedCall, ToolTimingStore } from "../storage/tool-timings.ts";
import { Redactor } from "../redaction/redactor.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { HarSources } from "../tools/har/tool.ts";
import {
  applyTodoOperation,
  formatTodos,
  summarizeTodos,
  type TodoStore,
  type TodoArguments,
} from "../tools/todo.ts";
import { AskBroker } from "../tools/ask.ts";
import { JobManager, type JobLimits } from "../commands/jobs.ts";
import { clip } from "../../../plugin-sdk/src/text.ts";

export type ActivitySink = (event: ActivityEvent) => void;

/**
 * How one tool call ended. Plugins hear it as `tool.finished`; a call that left no journal record
 * (`journaled` false) is also what they hear as `tool.completed` or `tool.failed`.
 */
interface ToolCompletion {
  readonly callId: string;
  readonly kind: string;
  readonly outcome: ToolOutcome;
  readonly journaled: boolean;
  readonly elapsedMs: number;
  /** 1 when the call named a file; the path itself never leaves. */
  readonly files: number;
  /** Lines of text an edit or write put in a file. */
  readonly lines: number;
}
type CompletionSink = (completion: ToolCompletion) => void;
const UNJOURNALED_KINDS: ReadonlySet<string> = new Set([
  "read",
  "search",
  "workspace-search",
  "skill-resource",
]);

const DEFAULT_TOOL_HEARTBEAT_MS = 2_000;
const MAX_INTENT_CHARS = 200;

interface RunToolsOptions {
  readonly todos: TodoStore;
  /** Interval between `tool.elapsed` events for a running tool; 0 disables heartbeats. */
  readonly heartbeatMs?: number;
  readonly redactor?: Redactor;
  /** Caps on background commands; defaults suit a person at a keyboard. */
  readonly jobs?: Partial<JobLimits>;
}

/** What a tool call in flight is: its kind, and for a package tool which one with its arguments. */
interface InFlightCall {
  readonly kind: string;
  readonly plugin?: { readonly packageId: string; readonly contributionId: string };
  /** For an MCP server's tool, the `server.tool` its card is named. */
  readonly mcp?: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  /** Set by a running command: the last lines it has printed, control characters escaped. */
  tail?: () => string;
}

/** A plugin asked the agent to carry on instead of settling the turn. */
interface ContinuedTurn {
  readonly scope: JournalScope;
  readonly profileId: string;
  /** 1 for the first time the turn was kept going. */
  readonly ordinal: number;
  readonly source: string;
  readonly reason: string;
}

/** A turn-end controller could not be asked, so the turn ended without its say. */
interface SettleSkippedTurn {
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly source: string;
  readonly why: string;
}

const MAX_REFUSED_SUBMISSIONS = 64;
const MAX_REFUSED_PER_SUBMISSION = 32;

/** How a card names an MCP server's tool, as a package's tool is `package.tool`. */
export const mcpToolLabel = (server: string | undefined, tool: string): string =>
  `${server ?? "mcp"}.${tool}`;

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
  /** What `@kind/...` addresses resolve against; the service fills it in. */
  readonly addresses = new AddressServices();
  /** Set by the service: where each journaled call's duration is kept for reloaded transcripts. */
  timings: ToolTimingStore | undefined;
  /** Set by the service: a plugin kept a turn going; it shows in the transcript as a marker. */
  onContinued: ((continuation: ContinuedTurn) => void) | undefined;
  /** Set by the service: the turn ended without a controller being heard; the person is told. */
  onSettleSkipped: ((skipped: SettleSkippedTurn) => void) | undefined;
  readonly #sinks = new Map<string, ActivitySink>();
  readonly #completions = new Map<string, CompletionSink>();
  /** Calls announced but not settled, so the transcript can name a tool call that has no outcome yet. */
  readonly inFlight = new Map<string, InFlightCall>();
  /** Refused calls by submission; they have no journal record, so the transcript reads them from here. */
  readonly #refused = new Map<string, RefusedCall[]>();
  /** Time a run has spent waiting for a person to decide an approval; it is not tool time. */
  readonly #approvalWaits = new Map<string, { total: number; open: number; since: number }>();

  constructor(options: RunToolsOptions) {
    this.todos = options.todos;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_TOOL_HEARTBEAT_MS;
    this.redactor = options.redactor ?? new Redactor();
    this.jobs = new JobManager(options.jobs);
    this.jobs.redact = (text) => this.redactor.text("transcript", text);
    this.hars = new HarSources((text) => this.redactor.text("transcript", builtinRedact(text)));
    if (!Number.isSafeInteger(this.heartbeatMs) || this.heartbeatMs < 0)
      throw new RangeError("heartbeatMs must be a non-negative integer");
  }

  /** Routes the activity of one submission to a client stream until the returned release runs. */
  bind(scope: JournalScope, sink: ActivitySink, completions?: CompletionSink): () => void {
    const key = JSON.stringify([scope.clientId, scope.submissionId]);
    this.#sinks.set(key, sink);
    if (completions) this.#completions.set(key, completions);
    return () => {
      if (this.#sinks.get(key) === sink) this.#sinks.delete(key);
      if (completions && this.#completions.get(key) === completions) this.#completions.delete(key);
    };
  }

  /** `decision` is an approval the person has to answer; the run's tool elapsed time leaves it out. */
  awaitingApproval<T>(runId: string | null, decision: Promise<T>): Promise<T> {
    if (runId === null) return decision;
    const wait = this.#approvalWaits.get(runId) ?? { total: 0, open: 0, since: 0 };
    if (wait.open++ === 0) wait.since = Date.now();
    this.#approvalWaits.set(runId, wait);
    return decision.finally(() => {
      if (--wait.open === 0) wait.total += Date.now() - wait.since;
    });
  }

  /** Milliseconds `runId` has spent waiting for approvals so far. */
  approvalWaitedMs(runId: string): number {
    const wait = this.#approvalWaits.get(runId);
    return wait === undefined ? 0 : wait.total + (wait.open > 0 ? Date.now() - wait.since : 0);
  }

  /** The run's wait ledger is no longer needed once no approval is open. */
  forgetApprovalWaits(runId: string): void {
    if (this.#approvalWaits.get(runId)?.open === 0) this.#approvalWaits.delete(runId);
  }

  noteRefusal(submissionId: string, call: RefusedCall): void {
    const known = this.#refused.get(submissionId) ?? [];
    this.#refused.delete(submissionId);
    this.#refused.set(submissionId, [...known, call].slice(-MAX_REFUSED_PER_SUBMISSION));
    if (this.#refused.size > MAX_REFUSED_SUBMISSIONS)
      this.#refused.delete(this.#refused.keys().next().value as string);
  }

  /** Calls the model made that could not be run at all: each leaves a failed card saying why. */
  noteUnrunCalls(
    scope: JournalScope,
    calls: readonly { readonly callId: string; readonly name: string }[],
    message: string,
  ): void {
    for (const { callId, name } of calls) {
      // The name is the model's own text, and need not be a tool's.
      const tool = this.redactor.text("transcript", name).slice(0, 128) || "tool";
      const call: RefusedCall = {
        callId,
        packageId: undefined,
        tool,
        headline: "Refused",
        what: `Run ${tool}`,
        message,
      };
      this.noteRefusal(scope.submissionId, call);
      this.timings?.recordRefusal(scope, call);
    }
  }

  refusedCalls(submissionId: string): readonly RefusedCall[] {
    return this.#refused.get(submissionId) ?? [];
  }

  completionsFor(scope: JournalScope): CompletionSink | undefined {
    return this.#completions.get(JSON.stringify([scope.clientId, scope.submissionId]));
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
  /** The text an edit (replacement) or a write (content) puts in the file. */
  readonly replacement?: string;
  readonly content?: string;
  readonly query?: string;
  readonly executable?: string;
  readonly argv?: readonly string[];
  readonly background?: boolean;
  readonly interactive?: boolean;
  readonly skillId?: string;
  readonly alias?: string;
  readonly binding?: {
    readonly serverName?: string;
    readonly entry?: {
      readonly descriptor?: unknown;
      readonly provenance?: { readonly name: string };
    };
    readonly alias?: string;
    readonly plugin?: {
      readonly key: { readonly packageId: string; readonly contributionId: string };
    };
  };
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly input?: { readonly query?: string; readonly pattern?: string };
  readonly args?: {
    readonly op?: string;
    readonly question?: string;
    readonly until?: string;
  };
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** A package tool by its package and tool names, never the model-facing alias, with its role and task when it has them. */
function pluginIntent(
  key: { readonly packageId: string; readonly contributionId: string },
  args: Readonly<Record<string, unknown>> = {},
): string {
  const [role, task] = [text(args["role"]), text(args["task"])];
  const name = `${key.packageId} ${key.contributionId.replace(/-tool$/u, "")}`;
  return clip(
    `Call ${name}${role === "" ? "" : ` (${role})`}${task === "" ? "" : `: ${task}`}`,
    80,
  );
}

/** Verb plus target for a call the model gave no intent for. */
export function derivedIntent(call: IntentSubject): string {
  switch (call.kind) {
    case "read":
      return `Read ${call.path}`;
    case "search":
      return `Search ${call.path} for "${clip(call.query ?? "", 80)}"`;
    case "workspace-search":
      return `Search the workspace for "${clip(call.input?.query ?? "", 80)}"`;
    case "glob":
      return `List files matching "${clip(call.input?.pattern ?? "", 80)}"`;
    case "edit":
      return `Edit ${call.path}`;
    case "write":
      return `Write ${call.path}`;
    case "command":
      return `Run ${clip([basename(call.executable ?? ""), ...(call.argv ?? [])].join(" "), 80)}${call.background === true ? " in the background" : ""}`;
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
      return `Ask you: ${clip(call.args?.question ?? "", 80)}`;
    case "wait":
      return "Wait for background jobs";
    default:
      return `Run ${call.kind}`;
  }
}

type ToolResultLike = {
  readonly status: string;
  readonly reason?: string;
  readonly forbidden?: true;
};

const MISFITS: Readonly<Record<string, string>> = {
  exists: "A file is already there, so nothing was written.",
  missing: "The file or its folder does not exist, so nothing was written.",
};

/** Why a file call did not fit what is on disk. It comes back as denied, yet nobody refused it. */
export function fileMisfit(result: ToolResultLike): string | undefined {
  return result.status === "denied" ? MISFITS[result.reason ?? ""] : undefined;
}

function outcomeOf(result: ToolResultLike): ToolOutcome {
  if (result.status === "completed" || result.status === "started") return "completed";
  if (result.forbidden) return "denied";
  if (fileMisfit(result) !== undefined) return "failed";
  if (result.status === "denied") return result.reason === "stopped" ? "stopped" : "denied";
  return "failed";
}

/** What a denied call's card says; only a file call's result tells the person's answer from a rule's. */
function deniedMessage(reason: string | undefined): string {
  return reason === "approval"
    ? "You denied this request, so it did not run."
    : "This request was denied, so it did not run.";
}

interface RunningTool {
  readonly startedAt: number;
  readonly timer: NodeJS.Timeout | undefined;
  readonly runId: string | undefined;
  /** The run's approval wait before this call began; later waits are taken off its elapsed time. */
  readonly waitedBefore: number;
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
  /** Runs this batch started calls for; their wait ledgers are dropped when it closes. */
  readonly #runs = new Set<string>();
  readonly #tools = new Map<string, string>();
  readonly #inFlight: Map<string, InFlightCall>;
  readonly #runTools: RunTools;
  /** What each call was, as the activity announced it. */
  readonly #intents = new Map<string, string>();
  /** What each call touched: whether it named a file and how many lines it wrote. */
  readonly #shapes = new Map<string, { files: number; lines: number }>();

  constructor(tools: RunTools, scope: JournalScope, sink: ActivitySink) {
    this.#runTools = tools;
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
    const written =
      call.kind === "edit" ? call.replacement : call.kind === "write" ? call.content : "";
    this.#shapes.set(callId, {
      files: call.path === undefined ? 0 : 1,
      lines: written ? written.split("\n").length - (written.endsWith("\n") ? 1 : 0) : 0,
    });
    const plugin = call.binding?.plugin?.key;
    const description = given ?? derivedIntent(call);
    this.#intents.set(callId, description);
    const mask = (value: string) => this.#redactor.text("transcript", value);
    // A running command's card says what runs; its saved form is only written when it ends.
    const command =
      call.kind === "command" && call.executable !== undefined
        ? { executable: mask(call.executable), argv: (call.argv ?? []).map(mask) }
        : undefined;
    this.#inFlight.set(inFlightKey(this.#scope.submissionId, callId), {
      kind: call.kind,
      ...(plugin === undefined ? {} : { plugin, arguments: call.arguments ?? {} }),
      ...(call.binding?.entry?.provenance === undefined
        ? {}
        : {
            mcp: mcpToolLabel(call.binding.serverName, call.binding.entry.provenance.name),
            arguments: call.arguments ?? {},
          }),
      ...(command === undefined ? {} : { arguments: command }),
    });
    this.#sink({
      kind: "run.intent",
      ...this.#ids(callId),
      text: this.#redactor.text("transcript", description),
      source: given === undefined ? "derived" : "model",
    });
  }

  /** Records why a hook kept a call from running; masked like every other thing a card shows. */
  refuse(
    callId: string,
    packageId: string | undefined,
    message: string,
    headline?: "Denied" | "Stopped" | "Refused",
  ): void {
    const call = this.#inFlight.get(inFlightKey(this.#scope.submissionId, callId));
    const mask = (value: string) => this.#redactor.text("transcript", value);
    const refused: RefusedCall = {
      callId,
      packageId,
      tool: call?.kind ?? this.#tools.get(callId) ?? "tool",
      what: mask(this.#intents.get(callId) ?? `Run ${call?.kind ?? "tool"}`),
      message: mask(message),
      ...(headline === undefined ? {} : { headline }),
    };
    this.#runTools.noteRefusal(this.#scope.submissionId, refused);
    this.#runTools.timings?.recordRefusal(this.#scope, refused);
  }

  /** Elapsed tool time: the call's wall time minus what the run spent waiting on approvals. */
  #elapsed(running: RunningTool): number {
    const waited =
      running.runId === undefined
        ? 0
        : this.#runTools.approvalWaitedMs(running.runId) - running.waitedBefore;
    return Math.max(0, Date.now() - running.startedAt - waited);
  }

  start(callId: string, timeoutMs: number | null, runId?: string): void {
    if (this.#running.has(callId)) return;
    const startedAt = Date.now();
    const tool = this.#tools.get(callId) ?? "tool";
    this.#sink({ kind: "tool.started", ...this.#ids(callId), tool, startedAt, timeoutMs });
    const waitedBefore = runId === undefined ? 0 : this.#runTools.approvalWaitedMs(runId);
    const timer =
      this.#heartbeatMs > 0
        ? setInterval(() => {
            const running = this.#running.get(callId);
            if (running === undefined) return;
            const tail = this.#inFlight
              .get(inFlightKey(this.#scope.submissionId, callId))
              ?.tail?.();
            this.#sink({
              kind: "tool.elapsed",
              ...this.#ids(callId),
              elapsedMs: this.#elapsed(running),
              ...(tail ? { tail } : {}),
            });
          }, this.#heartbeatMs)
        : undefined;
    timer?.unref();
    this.#running.set(callId, { startedAt, timer, runId, waitedBefore });
    if (runId !== undefined) this.#runs.add(runId);
  }

  finish(callId: string, result: ToolResultLike): void {
    // A call refused before it started still gets a closed started/finished pair.
    this.start(callId, null);
    const running = this.#running.get(callId);
    if (!running) return;
    clearInterval(running.timer);
    this.#running.delete(callId);
    this.#inFlight.delete(inFlightKey(this.#scope.submissionId, callId));
    const outcome = outcomeOf(result);
    const elapsedMs = this.#elapsed(running);
    this.#sink({ kind: "tool.finished", ...this.#ids(callId), elapsedMs, outcome });
    const kind = this.#tools.get(callId) ?? "";
    this.#runTools.timings?.record(this.#scope, callId, elapsedMs);
    // A hook's refusal already left the card that names the package; a second would repeat it.
    const named = this.#runTools
      .refusedCalls(this.#scope.submissionId)
      .some((refused) => refused.callId === callId);
    const misfit = fileMisfit(result);
    if (!named) {
      if (misfit !== undefined) this.refuse(callId, undefined, misfit, "Refused");
      else if (outcome === "denied")
        this.refuse(
          callId,
          undefined,
          result.forbidden && result.reason ? result.reason : deniedMessage(result.reason),
          "Denied",
        );
      else if (outcome === "stopped")
        this.refuse(callId, undefined, "You stopped the turn before this ran.", "Stopped");
      else if (!UNJOURNALED_KINDS.has(kind) && result.status === "stale")
        this.refuse(
          callId,
          undefined,
          "The file changed since it was read, so this was not done.",
          "Refused",
        );
      else if (!UNJOURNALED_KINDS.has(kind) && result.status === "rejected")
        this.refuse(callId, undefined, result.reason ?? "It could not be applied.", "Refused");
    }
    // A refused or stopped call touched nothing.
    const shape = outcome === "completed" ? this.#shapes.get(callId) : undefined;
    this.#runTools.completionsFor(this.#scope)?.({
      callId,
      kind,
      outcome,
      journaled: !UNJOURNALED_KINDS.has(kind),
      elapsedMs,
      files: shape?.files ?? 0,
      lines: shape?.lines ?? 0,
    });
  }

  /** Stops heartbeats for calls that never settled (the batch threw or reconciles). */
  close(): void {
    for (const running of this.#running.values()) clearInterval(running.timer);
    this.#running.clear();
    for (const runId of this.#runs) this.#runTools.forgetApprovalWaits(runId);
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
  const operation = { kind: "todo", ...input.args };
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
  if (input.args.op !== "view") input.sink?.({ kind: "todo.updated", phases: applied.phases });
  return {
    status: "completed",
    operation: "todo",
    value:
      input.args.op === "view"
        ? { summary: summarizeTodos(applied.phases), list: formatTodos(applied.phases) }
        : { summary: summarizeTodos(applied.phases) },
  };
}
