import type {
  PluginControllerInput,
  PluginControllerOutput,
  PluginObserverInput,
  PluginTransformInput,
} from "@synthryn/sypi/sdk/hooks";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { callOf, matches, type Call } from "./call.ts";
import { grantOf, type Hook, type Settings } from "./config.ts";
import type { Grants } from "./grants.ts";
import {
  bounded,
  environment,
  runCommand,
  verdictOf,
  type Invocation,
  type Outcome,
  type Verdict,
} from "./run.ts";

export type Reply =
  | { readonly status: "unchanged" }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message: string }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };

const UNCHANGED: Reply = { status: "unchanged" };

/** How a hook's last run ended; `issues` is a non-zero exit of a hook that reports rather than gates. */
export type Status = "ok" | "denied" | "issues" | "failed" | "timeout" | "skipped";
export interface RunInfo {
  readonly status: Status;
  readonly at: number;
  readonly ms: number;
  /** Exit code, why it was skipped, or why it failed; never the command's output. */
  readonly note: string;
  readonly runs: number;
}

/**
 * What the panel shows for a session. Request hooks run without effect authority, so it lives in
 * this process: it is there while the plugin runs, and gone when the plugin restarts.
 */
export interface SessionState {
  last: Record<string, RunInfo>;
}

export interface Deps {
  /** The admitted profile's settings; throws when they are invalid. */
  settings(occurrenceId: string, scope: PluginHostScope): Promise<Settings>;
  publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings | undefined,
    state: SessionState,
    status: string,
  ): Promise<void>;
  /** Shows the status line segment (empty hides it). */
  segment(occurrenceId: string, scope: PluginHostScope, text: string): Promise<void>;
  readonly workspace: string | undefined;
  readonly grants: Pick<Grants, "has" | "load" | "set">;
  readonly now?: () => number;
  readonly run?: (call: Invocation) => Promise<Outcome>;
}

const MEMO = 256;
/** Results by key for the most recent keys: a hook that is run again for the same call or prompt answers the same. */
class Memo<V> {
  private readonly values = new Map<string, V>();
  get(key: string, make: () => V): V {
    let value = this.values.get(key);
    if (value === undefined) {
      value = make();
      this.values.set(key, value);
      if (this.values.size > MEMO) this.values.delete(this.values.keys().next().value as string);
    }
    return value;
  }
}

interface Live {
  readonly state: SessionState;
  /** Calls that an after-call hook will look at, by call id. */
  readonly calls: Map<string, Call>;
  /** After-call runs the next request waits for, by call id. */
  readonly waiting: Map<string, { readonly done: Promise<void>; readonly release: () => void }>;
  pending: string[];
  readonly decisions: Memo<Promise<Reply>>;
  readonly prompts: Memo<Promise<Reply>>;
  /** What each request was given, so a repeated run of its hook gives the same. */
  readonly delivered: Map<string, string[]>;
  /** Runs whose turn-end hooks ran when the turn was about to settle, so settling does not run them twice. */
  readonly handled: Set<string>;
  /** Whether session-start hooks ran for this session. */
  started: boolean;
  /** Hooks that keep timing out: they are not run again until `until`; `delay` grows on each further timeout. */
  readonly paused: Map<string, { delay: number; until: number }>;
  /** The first line each status hook printed last, and what the status line shows now. */
  readonly segments: Map<string, string>;
  shown: string;
}

/** A hook that times out is paused 5 s, then twice as long each time it times out again, up to 300 s. */
const PAUSE_FIRST = 5000;
const PAUSE_MAX = 300000;

const cut = (text: string, limit: number) =>
  Buffer.from(text, "utf8").subarray(0, limit).toString("utf8");

export class Engine {
  private readonly cache = new Map<string, { revision: string; config: Settings }>();
  private readonly sessions = new Map<string, Live>();
  private readonly run: (call: Invocation) => Promise<Outcome>;
  private readonly now: () => number;
  constructor(private readonly deps: Deps) {
    this.run = deps.run ?? runCommand;
    this.now = deps.now ?? Date.now;
  }

  private live(sessionId: string): Live {
    let live = this.sessions.get(sessionId);
    if (!live) {
      live = {
        state: { last: {} },
        calls: new Map(),
        waiting: new Map(),
        pending: [],
        decisions: new Memo(),
        prompts: new Memo(),
        delivered: new Map(),
        handled: new Set(),
        started: false,
        paused: new Map(),
        segments: new Map(),
        shown: "",
      };
      this.sessions.set(sessionId, live);
    }
    return live;
  }

  /** The session's settings, read once per configuration revision, and the grants as they are now. */
  async config(occurrenceId: string, scope: PluginHostScope): Promise<Settings> {
    await this.deps.grants.load(occurrenceId);
    const known = this.cache.get(scope.sessionId);
    if (known?.revision === scope.configRevision) return known.config;
    const config = await this.deps.settings(occurrenceId, scope);
    this.cache.set(scope.sessionId, { revision: scope.configRevision, config });
    return config;
  }

  private note(live: Live, id: string, status: Status, ms: number, note: string) {
    const before = live.state.last[id];
    live.state.last[id] = {
      status,
      at: Date.now(),
      ms,
      note,
      runs: (before?.runs ?? 0) + (status === "skipped" ? 0 : 1),
    };
  }

  /** An ungranted hook is recorded as skipped so the panel can say so. */
  private allowed(live: Live, hook: Hook): boolean {
    if (this.deps.grants.has(grantOf(hook))) return true;
    this.note(live, hook.id, "skipped", 0, "not granted");
    return false;
  }

  private due(live: Live, hook: Hook, call: Call): boolean {
    return hook.enabled && matches(hook.matcher, call) && this.allowed(live, hook);
  }

  /** Runs one hook; `failed` is a crash, timeout or an exit code that is neither success nor refusal. */
  private async execute(
    live: Live,
    config: Settings,
    hook: Hook,
    scope: PluginHostScope,
    body: Record<string, unknown>,
    call?: Call,
    signal?: AbortSignal,
  ): Promise<Verdict & { failed: string | undefined }> {
    const pause = live.paused.get(hook.id);
    if (pause && this.now() < pause.until) {
      const seconds = Math.ceil((pause.until - this.now()) / 1000);
      this.note(live, hook.id, "skipped", 0, `paused ${seconds} s after timeouts`);
      return { allow: true, text: "", failed: "paused after repeated timeouts" };
    }
    const cwd = this.deps.workspace ?? process.cwd();
    const path = call?.path;
    if (hook.command.some((part) => part.includes("{path}")) && path === undefined) {
      this.note(live, hook.id, "skipped", 0, "the call has no file");
      return { allow: true, text: "", failed: undefined };
    }
    const argv = hook.command.map((part) => part.replaceAll("{path}", path ?? ""));
    const outcome = await this.run({
      argv,
      cwd,
      timeoutMs: hook.timeoutMs,
      ...(signal ? { signal } : {}),
      env: environment({
        SYPI_HOOK_EVENT: hook.event,
        SYPI_HOOK_ID: hook.id,
        SYPI_WORKSPACE: cwd,
      }),
      stdin: JSON.stringify({
        event: hook.event,
        hook: hook.id,
        session: scope.sessionId,
        cwd,
        ...body,
      }),
    });
    if (!outcome.timedOut) live.paused.delete(hook.id);
    else {
      const delay = Math.min(PAUSE_MAX, pause ? pause.delay * 2 : PAUSE_FIRST);
      live.paused.set(hook.id, { delay, until: this.now() + delay });
    }
    const verdict = verdictOf(outcome, config.maxOutputBytes, hook.event === "pre-tool");
    const failed = outcome.timedOut
      ? `timed out after ${hook.timeoutMs / 1000} s`
      : outcome.error !== undefined
        ? bounded(outcome.error, 120)
        : outcome.exit === 0 || outcome.exit === 2
          ? undefined
          : `exit ${outcome.exit}`;
    const status: Status = outcome.timedOut
      ? "timeout"
      : !verdict.allow
        ? "denied"
        : failed === undefined
          ? "ok"
          : // A checker that exits non-zero after a call has done its job; before one it is broken.
            outcome.error === undefined && outcome.exit !== null && hook.event !== "pre-tool"
            ? "issues"
            : "failed";
    this.note(live, hook.id, status, outcome.ms, failed ?? `exit ${outcome.exit}`);
    return { ...verdict, failed };
  }

  /**
   * The request hooks. A pre-tool hook is a guard, so when the settings or the engine fail the call
   * is refused rather than run unchecked. The other phases are advisory: they leave the request
   * unchanged and tell the agent on its next request that the hooks did not run.
   */
  async handle(occurrenceId: string, input: PluginTransformInput): Promise<Reply> {
    try {
      const config = await this.config(occurrenceId, input.scope);
      if (!config.enabled || config.hooks.length === 0) return UNCHANGED;
      const live = this.live(input.scope.sessionId);
      if (input.phase === "tool.before_effect") return await this.tool(config, input, live);
      if (input.phase === "message.before_request") return await this.prompt(config, input, live);
      return await this.context(config, input, live);
    } catch (error) {
      const why = bounded(error instanceof Error ? error.message : String(error), 120);
      if (input.phase === "tool.before_effect")
        return refuse(`Shell hooks could not run (${why}), so the call is refused.`);
      const notice = `Shell hooks did not run: ${why}`;
      if (input.phase === "message.before_request") {
        this.live(input.scope.sessionId).pending.push(notice);
        return UNCHANGED;
      }
      return input.instructions.length >= 128
        ? UNCHANGED
        : { status: "replaced", value: { instructions: [...input.instructions, notice] } };
    }
  }

  private tool(
    config: Settings,
    input: Extract<PluginTransformInput, { phase: "tool.before_effect" }>,
    live: Live,
  ): Promise<Reply> {
    const { callId } = input.tool;
    return live.decisions.get(callId, async () => {
      const call = callOf(input.tool, this.deps.workspace);
      const body = { tool: call };
      for (const hook of config.hooks) {
        if (hook.event !== "pre-tool" || !this.due(live, hook, call)) continue;
        const result = await this.execute(live, config, hook, input.scope, body, call);
        const why = !result.allow
          ? `Hook "${hook.id}" refused this call${result.text ? `: ${result.text}` : "."}`
          : result.failed !== undefined && hook.failure === "deny"
            ? `Hook "${hook.id}" failed (${result.failed}), so the call is refused.`
            : undefined;
        if (why !== undefined) {
          // The refusal card is for the user; the model learns why on its next request.
          live.pending.push(`${why} (${call.name}${call.path ? ` ${call.path}` : ""})`);
          return refuse(why);
        }
      }
      const after = config.hooks.some(
        (hook) => hook.event === "post-tool" && this.due(live, hook, call),
      );
      if (after) this.expect(live, callId, call);
      return UNCHANGED;
    });
  }

  /** Remembers a call an after-call hook will look at, and makes the next request wait for it. */
  private expect(live: Live, callId: string, call: Call) {
    live.calls.set(callId, call);
    if (live.calls.size > MEMO) live.calls.delete(live.calls.keys().next().value as string);
    const { promise, resolve } = Promise.withResolvers<void>();
    live.waiting.set(callId, { done: promise, release: resolve });
    // A call another plugin refused never completes: do not hold the next request for it for good.
    setTimeout(resolve, 30000).unref();
    void promise.then(() => live.waiting.delete(callId));
  }

  private prompt(
    config: Settings,
    input: Extract<PluginTransformInput, { phase: "message.before_request" }>,
    live: Live,
  ): Promise<Reply> {
    const message = input.messages.findLast((entry) => entry.role === "user");
    if (!message) return Promise.resolve(UNCHANGED);
    return live.prompts.get(message.id, async () => {
      const text = bounded(message.text, 8000);
      await this.start(config, input.scope, live);
      for (const hook of config.hooks) {
        if (hook.event !== "prompt" || !hook.enabled || !this.allowed(live, hook)) continue;
        const result = await this.execute(live, config, hook, input.scope, { prompt: text });
        if (!result.allow)
          return refuse(
            `Hook "${hook.id}" blocked this message${result.text ? `: ${result.text}` : "."}`,
          );
        if (result.failed !== undefined && hook.failure === "deny")
          return refuse(`Hook "${hook.id}" failed (${result.failed}), so the message is not sent.`);
        if (hook.feedback && result.text)
          live.pending.push(`Hook "${hook.id}" on the user's message:\n${result.text}`);
      }
      return UNCHANGED;
    });
  }

  /** Runs the session-start hooks once, just before the session's first message is sent. */
  private async start(config: Settings, scope: PluginHostScope, live: Live) {
    if (live.started) return;
    live.started = true;
    for (const hook of config.hooks) {
      if (hook.event !== "session-start" || !hook.enabled || !this.allowed(live, hook)) continue;
      const result = await this.execute(live, config, hook, scope, {});
      if (hook.feedback && result.text)
        live.pending.push(`Hook "${hook.id}" at the start of the session:\n${result.text}`);
    }
  }

  /** Adds what the hooks produced; a repeated run of the same request's hook adds the same again, and anything since. */
  private async context(
    config: Settings,
    input: Extract<PluginTransformInput, { phase: "model.before_request" }>,
    live: Live,
  ): Promise<Reply> {
    if (live.waiting.size > 0 && config.settleMs > 0)
      await Promise.race([
        Promise.all([...live.waiting.values()].map((wait) => wait.done)),
        new Promise((resolve) => setTimeout(resolve, config.settleMs).unref()),
      ]);
    const id = input.scope.operationId;
    const given = [...(live.delivered.get(id) ?? []), ...new Set(live.pending)];
    live.pending = [];
    live.delivered.set(id, given);
    if (live.delivered.size > 32)
      live.delivered.delete(live.delivered.keys().next().value as string);
    if (given.length === 0 || input.instructions.length >= 128) return UNCHANGED;
    const text = cut(given.join("\n\n"), config.maxContextBytes);
    return { status: "replaced", value: { instructions: [...input.instructions, text] } };
  }

  /** Observed events: after a tool call completed, and when a turn settled. */
  async observe(occurrenceId: string, event: PluginObserverInput, signal?: AbortSignal) {
    if (event.context.kind !== "operation") return;
    const { scope } = event.context;
    const config = await this.config(occurrenceId, scope);
    const live = this.live(scope.sessionId);
    const callId = event.relatedId;
    if (event.phase === "tool.completed" || event.phase === "tool.failed") {
      const call = callId === null ? undefined : live.calls.get(callId);
      if (callId === null || !call) return;
      live.calls.delete(callId);
      try {
        if (event.phase === "tool.completed" && config.enabled)
          for (const hook of config.hooks) {
            if (hook.event !== "post-tool" || !this.due(live, hook, call)) continue;
            const result = await this.execute(
              live,
              config,
              hook,
              scope,
              { tool: call, outcome: "completed" },
              call,
              signal,
            );
            if (hook.feedback && result.text)
              live.pending.push(
                `Hook "${hook.id}" ran after ${call.name}${call.path ? ` ${call.path}` : ""}:\n${result.text}`,
              );
          }
      } finally {
        live.waiting.get(callId)?.release();
      }
    } else if (event.phase === "approval.waiting" && config.enabled) {
      for (const hook of config.hooks) {
        if (hook.event !== "approval" || !hook.enabled || !this.allowed(live, hook)) continue;
        const result = await this.execute(
          live,
          config,
          hook,
          scope,
          { approval: callId },
          undefined,
          signal,
        );
        if (hook.feedback && result.text)
          live.pending.push(`Hook "${hook.id}" on an approval request:\n${result.text}`);
      }
    } else if (event.phase === "run.settled" && config.enabled) {
      await this.status(occurrenceId, config, scope, live, event.outcome, signal);
      // The settle controller already ran them for a turn that finished normally.
      if (live.handled.delete(scope.runId) && event.outcome === "completed") return;
      for (const hook of config.hooks) {
        if (hook.event !== "turn-end" || !hook.enabled || !this.allowed(live, hook)) continue;
        const result = await this.execute(
          live,
          config,
          hook,
          scope,
          { outcome: event.outcome },
          undefined,
          signal,
        );
        if (hook.feedback && result.text)
          live.pending.push(
            `Hook "${hook.id}" ran when the last turn ${event.outcome}:\n${result.text}`,
          );
      }
    }
  }

  /** Runs the status hooks and shows the first line each printed as the status line segment. */
  private async status(
    occurrenceId: string,
    config: Settings,
    scope: PluginHostScope,
    live: Live,
    outcome: string,
    signal?: AbortSignal,
  ) {
    for (const hook of config.hooks) {
      if (hook.event !== "status" || !hook.enabled || !this.allowed(live, hook)) continue;
      const result = await this.execute(live, config, hook, scope, { outcome }, undefined, signal);
      const line = result.failed === undefined ? (result.text.split("\n")[0] ?? "").trim() : "";
      if (line) live.segments.set(hook.id, Array.from(line).slice(0, 60).join(""));
      else live.segments.delete(hook.id);
    }
    const text = config.hooks
      .map((hook) => live.segments.get(hook.id))
      .filter(Boolean)
      .join(" · ");
    if (text === live.shown) return;
    await this.deps.segment(occurrenceId, scope, text);
    live.shown = text;
  }

  /**
   * The turn is about to settle. Turn-end hooks run now; one set to `failure: "deny"` that fails
   * keeps the agent working, with its output as the instruction. The runtime bounds how many times
   * a turn may be kept going, so a hook that never passes cannot hold it open.
   */
  async settle(
    occurrenceId: string,
    input: PluginControllerInput,
  ): Promise<PluginControllerOutput> {
    const settled: PluginControllerOutput = { decision: "settle" };
    try {
      const config = await this.config(occurrenceId, input.scope);
      if (!config.enabled) return settled;
      const live = this.live(input.scope.sessionId);
      live.handled.add(input.scope.runId);
      for (const hook of config.hooks) {
        if (hook.event !== "turn-end" || !hook.enabled || !this.allowed(live, hook)) continue;
        const result = await this.execute(live, config, hook, input.scope, {
          outcome: "completed",
          continuation: input.depth,
        });
        if (hook.failure === "deny" && (!result.allow || result.failed !== undefined)) {
          const why = result.failed ?? "it refused to let the turn end";
          return {
            decision: "continue",
            reason: `Hook "${hook.id}" failed (${why})`,
            instruction: cut(
              `Hook "${hook.id}" failed when you were about to finish (${why}).${
                hook.feedback && result.text ? `\n${result.text}` : ""
              }\nFix what it reports, then finish.`,
              config.maxContextBytes,
            ),
          };
        }
        if (hook.feedback && result.text)
          live.pending.push(`Hook "${hook.id}" ran when the last turn completed:\n${result.text}`);
      }
      return settled;
    } catch {
      return settled;
    }
  }

  /** The person's yes or no. A yes names the full digest they read, so a command changed since is refused. */
  private async decide(
    occurrenceId: string,
    config: Settings,
    verb: "grant" | "revoke",
    id: string,
    digest: string,
  ): Promise<string> {
    const hook = config.hooks.find((item) => item.id === id);
    if (!hook) return `✗ No hook named "${id.slice(0, 48)}"`;
    const wanted = grantOf(hook);
    if (verb === "grant" && digest !== wanted)
      return `✗ Not granted: read the command below, then type /hooks grant ${id} ${wanted}`;
    await this.deps.grants.set(occurrenceId, wanted, verb === "grant");
    return verb === "grant" ? `● Granted "${id}"` : `○ Revoked "${id}"`;
  }

  /** `/hooks`: what is set, whether each hook is granted, and how its last run ended. */
  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    const [verb = "", id = "", digest = ""] = said.trim().split(/\s+/u);
    const word = verb.toLowerCase();
    const { state } = this.live(scope.sessionId);
    let config: Settings | undefined;
    let status: string;
    try {
      config = await this.config(occurrenceId, scope);
      if (word === "grant" || word === "revoke") {
        status = await this.decide(occurrenceId, config, word, id, digest);
      } else if (word === "reset") {
        state.last = {};
        status = "○ Cleared the last-run records";
      } else if (word === "" || word === "status") {
        const on = config.hooks.filter((hook) => hook.enabled);
        const ready = on.filter((hook) => this.deps.grants.has(grantOf(hook))).length;
        const waiting = on.length - ready;
        status = `${config.enabled ? "● Hooks on" : "○ Hooks off"} · ${ready} ready · ${waiting} waiting for a grant`;
      } else
        status =
          "Use /hooks to see the hooks and their last runs, /hooks grant or revoke to allow or stop one, or /hooks reset to clear the records.";
    } catch (error) {
      status = `✗ ${error instanceof Error ? error.message : String(error)}`;
    }
    await this.deps.publish(occurrenceId, scope, config, state, status);
    return { text: status };
  }
}

const refuse = (message: string): Reply => ({
  status: "refused",
  reason: "policy",
  message: Array.from(message).slice(0, 400).join(""),
});
