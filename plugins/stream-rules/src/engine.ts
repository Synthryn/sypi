import { createHash } from "node:crypto";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { PluginHostScope } from "sypi/sdk/host";
import {
  callOf,
  compile,
  matchesCall,
  type Action,
  type Compiled,
  type Settings,
} from "./rules.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message?: string }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };

const UNCHANGED: Outcome = { status: "unchanged" };
const REFUSED: Outcome = { status: "refused", reason: "policy" };
const RECENT = 20;

export interface Hit {
  readonly rule: string;
  readonly action: Action;
  /** What matched, without the matched text: a reply, or the call's kind and file. */
  readonly what: string;
}

/**
 * What the panel shows for a session. Request hooks run without effect authority, so it lives in
 * this process: it is there while the plugin runs, and gone when the plugin restarts.
 */
export interface SessionState {
  hits: Record<string, number>;
  recent: Hit[];
  /** Why the last turn was stopped. */
  stopped: string | undefined;
}

export const emptyState = (): SessionState => ({ hits: {}, recent: [], stopped: undefined });

export interface Deps {
  /** The admitted profile's settings; throws when they are invalid. */
  settings(occurrenceId: string, scope: PluginHostScope): Promise<Settings>;
  /** Shows the session's rules and hits in the panel (from `/rules`, which may publish). */
  publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings | undefined,
    state: SessionState,
    status: string,
  ): Promise<void>;
  readonly workspace: string | undefined;
}

/** A stop: `why` is for the panel, `shown` is the rule's own words for the card on the failed turn. */
interface Why {
  readonly why: string;
  readonly shown: string;
}

/** What one session remembers while the process lives. */
interface Live {
  /** User messages in the latest request: a hold lifts once the user has said something since. */
  users: number;
  /** Replies and calls already judged, so a repeated hook run neither counts nor fires twice. */
  readonly seen: Set<string>;
  pending: string[];
  readonly held: Map<string, number>;
  /** Why the next request must not go out, set by a stopping tool rule. */
  stopNext: Why | undefined;
  /** Requests already stopped, with why: a repeat of the same request stays stopped. */
  readonly stopped: Map<string, Why>;
  /** What each request was given, so a repeated run of its hook gives the same. */
  readonly delivered: Map<string, string[]>;
  readonly state: SessionState;
  /** The user-message count when each rule last acted, for `repeatMode` and `repeatGap`. */
  readonly acted: Map<string, number>;
}

const SEEN_LIMIT = 4096;
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export class Engine {
  private readonly cache = new Map<
    string,
    { readonly revision: string; readonly config: Settings; readonly rules: Compiled[] }
  >();
  private readonly sessions = new Map<string, Live>();
  constructor(private readonly deps: Deps) {}

  private live(sessionId: string): Live {
    let live = this.sessions.get(sessionId);
    if (!live) {
      live = {
        users: 0,
        seen: new Set(),
        pending: [],
        held: new Map(),
        stopNext: undefined,
        stopped: new Map(),
        delivered: new Map(),
        state: emptyState(),
        acted: new Map(),
      };
      this.sessions.set(sessionId, live);
    }
    return live;
  }

  /** The session's rules, built once per configuration revision. */
  async rules(occurrenceId: string, scope: PluginHostScope) {
    const known = this.cache.get(scope.sessionId);
    if (known?.revision === scope.configRevision) return known;
    const config = await this.deps.settings(occurrenceId, scope);
    const entry = { revision: scope.configRevision, config, rules: compile(config.rules) };
    this.cache.set(scope.sessionId, entry);
    return entry;
  }

  /** Counts hits and keeps the last few. */
  private record(live: Live, hits: readonly Hit[]) {
    for (const hit of hits) live.state.hits[hit.rule] = (live.state.hits[hit.rule] ?? 0) + 1;
    live.state.recent = [...live.state.recent, ...hits].slice(-RECENT);
  }

  /** Whether the settings let a rule act now: not twice in `once` mode, not within `repeatGap` user messages. */
  private ready(live: Live, config: Settings, rule: string): boolean {
    const at = live.acted.get(rule);
    return (
      at === undefined || (config.repeatMode === "every" && live.users - at >= config.repeatGap)
    );
  }

  private once(live: Live, key: string): boolean {
    if (live.seen.has(key)) return false;
    live.seen.add(key);
    if (live.seen.size > SEEN_LIMIT) live.seen.delete(live.seen.values().next().value as string);
    return true;
  }

  /**
   * The request hooks. The tool phase can hold a call, so when the rules cannot be read or applied
   * it fails closed and refuses the call. The message and reminder phases are advisory: they leave
   * the request unchanged and queue a notice for the agent's next request.
   */
  async handle(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      const { config, rules } = await this.rules(occurrenceId, input.scope);
      if (!config.enabled || rules.length === 0) return UNCHANGED;
      const live = this.live(input.scope.sessionId);
      if (input.phase === "message.before_request")
        return this.messages(input, rules, live, config);
      if (input.phase === "tool.before_effect") return this.tool(input, rules, live, config);
      return this.remind(input, live, config.maxReminderBytes);
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 120);
      if (input.phase === "tool.before_effect") {
        const message = `Stream rules could not be read (${why}), so the call is held.`;
        return { status: "refused", reason: "policy", message };
      }
      const notice = `Stream rules did not run: ${why}`;
      if (input.phase === "message.before_request") {
        this.live(input.scope.sessionId).pending.push(notice);
        return UNCHANGED;
      }
      return input.instructions.length >= 128
        ? UNCHANGED
        : { status: "replaced", value: { instructions: [...input.instructions, notice] } };
    }
  }

  private refuse(live: Live, operationId: string, stop: Why): Outcome {
    live.stopped.set(operationId, stop);
    live.state.stopped = stop.why;
    return {
      status: "refused",
      reason: "policy",
      message: Array.from(stop.shown).slice(0, 400).join(""),
    };
  }

  private messages(
    input: Extract<PluginTransformInput, { phase: "message.before_request" }>,
    rules: readonly Compiled[],
    live: Live,
    config: Settings,
  ): Outcome {
    const { operationId } = input.scope;
    const again = live.stopped.get(operationId);
    if (again !== undefined) return this.refuse(live, operationId, again);
    live.users = input.messages.filter((message) => message.role === "user").length;
    const hits: Hit[] = [];
    let stop = live.stopNext;
    live.stopNext = undefined;
    const repeats = new Map<string, number>();
    for (const message of input.messages) {
      if (message.role !== "assistant") continue;
      const sum = digest(message.text);
      const nth = repeats.get(sum) ?? 0;
      repeats.set(sum, nth + 1);
      if (!this.once(live, `text:${sum}:${nth}`)) continue;
      for (const { rule, regex } of rules) {
        if (rule.watch !== "text" || !regex?.test(message.text)) continue;
        if (!this.ready(live, config, rule.id)) continue;
        live.acted.set(rule.id, live.users);
        const text = rule.message ?? `A reply matched rule "${rule.id}".`;
        hits.push({ rule: rule.id, action: rule.action, what: "assistant reply" });
        if (rule.action === "stop")
          stop ??= { why: `Rule "${rule.id}" stopped this turn: ${text}`, shown: text };
        else live.pending.push(`Rule "${rule.id}": ${text}`);
      }
    }
    this.record(live, hits);
    return stop === undefined ? UNCHANGED : this.refuse(live, operationId, stop);
  }

  private tool(
    input: Extract<PluginTransformInput, { phase: "tool.before_effect" }>,
    rules: readonly Compiled[],
    live: Live,
    config: Settings,
  ): Outcome {
    const call = callOf(input.tool, this.deps.workspace);
    const hits: Hit[] = [];
    let refused = false;
    for (const compiled of rules) {
      const { rule } = compiled;
      if (rule.watch !== "tool" || !matchesCall(compiled, call)) continue;
      const judged = `call:${input.tool.callId}:${rule.id}`;
      // A call already judged keeps its answer when its hook runs again; a new one waits its turn.
      if (!live.seen.has(judged) && !this.ready(live, config, rule.id)) continue;
      const first = this.once(live, judged);
      if (first) live.acted.set(rule.id, live.users);
      const text = rule.message ?? `The call "${call.what}" matched rule "${rule.id}".`;
      if (rule.action === "remind") {
        if (first) live.pending.push(`Rule "${rule.id}": ${text}`);
      } else if (rule.action === "stop") {
        live.stopNext = {
          why: `Rule "${rule.id}" stopped this turn at ${call.what}: ${text}`,
          shown: `${rule.id} stopped the turn at ${call.what}: ${text}`,
        };
        refused = true;
      } else {
        const key = `${rule.id}\0${call.label}`;
        const asked = live.held.get(key);
        // The user said something since the call was held: that answer lifts the hold, once.
        if (asked !== undefined && live.users > asked) {
          live.held.delete(key);
          continue;
        }
        live.held.set(key, live.users);
        if (first)
          live.pending.push(
            `Rule "${rule.id}" held ${call.what}: ${text} Ask the user for permission and say what you would change; retry only after they answer.`,
          );
        refused = true;
      }
      if (first) hits.push({ rule: rule.id, action: rule.action, what: call.what });
    }
    this.record(live, hits);
    return refused ? REFUSED : UNCHANGED;
  }

  /** Adds what the rules queued; a repeated run of the same request's hook adds the same again, and anything queued since. */
  private remind(
    input: Extract<PluginTransformInput, { phase: "model.before_request" }>,
    live: Live,
    limit: number,
  ): Outcome {
    const id = input.scope.operationId;
    const given = [...(live.delivered.get(id) ?? []), ...new Set(live.pending)];
    live.pending = [];
    live.delivered.set(id, given);
    if (live.delivered.size > 32)
      live.delivered.delete(live.delivered.keys().next().value as string);
    if (given.length === 0 || input.instructions.length >= 128) return UNCHANGED;
    const text = Buffer.from(given.join("\n"), "utf8").subarray(0, limit).toString("utf8");
    return { status: "replaced", value: { instructions: [...input.instructions, text] } };
  }

  /** `/rules`: what is set, how often each rule fired, and the last hits. */
  async command(occurrenceId: string, scope: PluginHostScope, said: string) {
    const word = said.trim().toLowerCase();
    const { state } = this.live(scope.sessionId);
    let config: Settings | undefined;
    let status: string;
    try {
      config = (await this.rules(occurrenceId, scope)).config;
      if (word === "reset") {
        state.hits = {};
        state.recent = [];
        state.stopped = undefined;
        status = "○ Cleared the hit counts";
      } else if (word === "" || word === "status") {
        const total = Object.values(state.hits).reduce((sum, count) => sum + count, 0);
        const on = compile(config.rules).length;
        status = `${config.enabled ? "● Watching" : "○ Off"} ${on} rule${on === 1 ? "" : "s"} · ${total} hit${total === 1 ? "" : "s"} this session`;
      } else
        status = "Use /rules to see the rules and their hits, or /rules reset to clear the counts.";
    } catch (error) {
      status = `✗ ${error instanceof Error ? error.message : String(error)}`;
    }
    await this.deps.publish(occurrenceId, scope, config, state, status);
    return { text: status };
  }
}
