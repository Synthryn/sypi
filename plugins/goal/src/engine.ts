import { randomUUID } from "node:crypto";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type {
  PluginControllerInput,
  PluginControllerOutput,
  PluginObserverInput,
  PluginTransformInput,
  PluginTransformOutput,
} from "@synthryn/sypi/sdk/hooks";
import * as model from "./goal.ts";
import type { Goal, Result, Status } from "./goal.ts";
import type { Io, Severity } from "./io.ts";

/** What observers saw that is not saved yet. Observers only touch this, so they answer at once. */
interface Live {
  tokens: number;
  tools: number;
  stopped: boolean;
  /** The run whose turns the settle hook extended. */
  continuedRun: string | null;
}

export const USAGE =
  "/goal [guided] <objective> [--budget 200k], pause, resume, complete, drop, budget <tokens|off>, status";
const MAX_HOOK_INSTRUCTIONS = 128;

const NOTICES: Partial<Record<Status, [Severity, string]>> = {
  complete: ["info", "Goal complete"],
  blocked: ["warning", "Goal blocked"],
  limited: ["warning", "Goal token budget reached"],
};

const required = (field: unknown, label: string): string => {
  if (typeof field !== "string" || field.trim() === "") throw new Error(`${label} is required.`);
  return field;
};

export type Summary = {
  status: string;
  phase: Status | "none";
  goalText: string;
  progressNote: string;
  tokensUsed: number;
  tokenBudget: number;
  turns: number;
  message: string;
  /** Asks the host to let the turn of a goal the person just started or resumed carry on; the host asks the person. */
  continuation?: { turns: number; tokens: number };
};

/** The most turns asked for in one go; the host holds its own, lower or equal, ceiling. */
const GOAL_TURNS = 100;
/**
 * Every input token of every model call counts against the allowance, cached input included, so it
 * is asked for generously; the goal's own `--budget` is what bounds spend.
 */
const GOAL_TOKENS = 20_000_000;
/** The host shows this to the person, who may refuse; the package never counts on it being granted. */
const allowance = (): NonNullable<Summary["continuation"]> => ({
  turns: GOAL_TURNS,
  tokens: GOAL_TOKENS,
});

export class Engine {
  private readonly live = new Map<string, Live>();
  private readonly chain = new Map<string, Promise<unknown>>();
  /** The last known goal per session, for the request hook that must not wait on the host. */
  private readonly known = new Map<string, Goal | null>();

  constructor(
    private readonly io: Io,
    private readonly now: () => number = Date.now,
    private readonly report: (error: unknown) => void = () => undefined,
  ) {}

  private pending(sessionId: string): Live {
    let live = this.live.get(sessionId);
    if (live === undefined)
      this.live.set(
        sessionId,
        (live = { tokens: 0, tools: 0, stopped: false, continuedRun: null }),
      );
    return live;
  }

  /** Operations on one session's goal run one at a time. */
  private locked<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.chain.get(sessionId) ?? Promise.resolve()).then(work);
    this.chain.set(
      sessionId,
      run.catch(() => undefined),
    );
    return run;
  }

  private async write(
    occ: string,
    scope: PluginHostScope,
    from: Goal | null,
    to: Goal | null,
  ): Promise<void> {
    if (to === from) return;
    await this.io.save(occ, scope, to);
    this.known.set(scope.sessionId, to);
  }

  /** Saves `to`, shows it, and says so when the status moved somewhere the person should hear about. */
  private async commit(
    occ: string,
    scope: PluginHostScope,
    from: Goal | null,
    to: Goal | null,
    tell = true,
  ) {
    await this.write(occ, scope, from, to);
    await this.io.publish(occ, scope, to);
    const notice =
      tell && to !== null && to.status !== from?.status ? NOTICES[to.status] : undefined;
    if (notice)
      await this.io.notice(occ, scope, notice[0], `${notice[1]}: ${to?.objective.slice(0, 120)}`);
  }

  /** The saved goal with what observers saw since folded in: spend, and a Stop the person pressed. */
  private async current(occ: string, scope: PluginHostScope): Promise<Goal | null> {
    const saved = await this.io.load(occ, scope);
    const live = this.pending(scope.sessionId);
    const tokens = live.tokens;
    const stopped = live.stopped;
    live.tokens = 0;
    live.stopped = false;
    let goal = saved;
    if (goal !== null && tokens > 0) goal = model.addUsage(goal, tokens, this.now());
    if (goal !== null && stopped && goal.status === "active") {
      const paused = model.pause(goal, this.now(), "Paused: you stopped the run");
      if (paused.ok) goal = paused.goal;
    }
    try {
      if (goal !== saved) await this.commit(occ, scope, saved, goal);
    } catch (error) {
      live.tokens += tokens;
      live.stopped ||= stopped;
      throw error;
    }
    this.known.set(scope.sessionId, goal);
    return goal;
  }

  private summary(goal: Goal | null, message: string, status = "shown"): Summary {
    return {
      status,
      phase: goal?.status ?? "none",
      goalText: goal?.objective ?? "",
      progressNote: goal?.note ?? "",
      tokensUsed: goal?.used ?? 0,
      tokenBudget: goal?.budget ?? 0,
      turns: goal?.turns ?? 0,
      message,
    };
  }

  private async apply(
    occ: string,
    scope: PluginHostScope,
    status: string,
    step: (goal: Goal) => Result,
    tell = false,
  ): Promise<Summary> {
    return this.locked(scope.sessionId, async () => {
      const goal = await this.current(occ, scope);
      if (goal === null)
        throw new Error("No goal in this session. Start one with /goal <objective>.");
      const result = step(goal);
      if (!result.ok) throw new Error(result.reason);
      await this.commit(occ, scope, goal, result.goal, tell);
      return this.summary(result.goal, `${status}: ${result.goal.objective.slice(0, 120)}`, status);
    });
  }

  /** `/goal ...` */
  async command(occ: string, scope: PluginHostScope, text: string): Promise<Summary> {
    const word = text.trim();
    const [head = "", ...rest] = word.split(/\s+/u);
    const arg = rest.join(" ");
    const now = this.now();
    // A verb counts only on its own (budget with its one value), so "pause the migration" is an objective.
    const verb =
      word === ""
        ? "status"
        : rest.length === 0 || (head.toLowerCase() === "budget" && rest.length === 1)
          ? head.toLowerCase()
          : "";
    switch (verb) {
      case "status":
        return this.locked(scope.sessionId, async () => {
          const goal = await this.current(occ, scope);
          await this.io.publish(occ, scope, goal, true);
          return this.summary(
            goal,
            goal === null ? "No goal in this session." : `${goal.status}: ${goal.objective}`,
          );
        });
      case "pause":
      case "stop":
        return this.apply(occ, scope, "paused", (goal) => model.pause(goal, now));
      case "resume": {
        const resumed = await this.apply(occ, scope, "resumed", (goal) => model.resume(goal, now));
        const goal = this.known.get(scope.sessionId);
        return goal?.status === "active" ? { ...resumed, continuation: allowance() } : resumed;
      }
      case "complete":
        return this.apply(occ, scope, "completed", (goal) =>
          model.complete(goal, now, "Marked complete by you"),
        );
      case "drop":
      case "clear":
        return this.locked(scope.sessionId, async () => {
          const goal = await this.current(occ, scope);
          if (goal === null) throw new Error("No goal in this session.");
          await this.commit(occ, scope, goal, null);
          return this.summary(null, "Goal dropped.", "dropped");
        });
      case "budget": {
        const budget = arg === "off" || arg === "none" ? null : model.parseBudget(arg);
        if (budget === undefined)
          throw new Error("Use /goal budget <tokens> (for example 200k) or /goal budget off.");
        return this.apply(
          occ,
          scope,
          "budget set",
          (goal) => model.setBudget(goal, budget, now),
          true,
        );
      }
      default:
    }
    // `guided` as a first word is the subcommand; on its own it has nothing to guide.
    const guidedWord = /^guided(?:\s+|$)/iu.exec(word);
    if (guidedWord !== null && word.length === guidedWord[0].trimEnd().length)
      throw new Error("Use /goal guided <objective>.");
    const guided = guidedWord !== null || (await this.io.guided(occ));
    return this.start(
      occ,
      scope,
      guidedWord === null ? word : word.slice(guidedWord[0].length),
      guided,
    );
  }

  private async start(
    occ: string,
    scope: PluginHostScope,
    text: string,
    guided: boolean,
  ): Promise<Summary> {
    const flag = /(?:^|\s)--budget(?:=|\s+)(\S+)/u.exec(text);
    const budget = flag === null ? null : model.parseBudget(flag[1] ?? "");
    if (budget === undefined)
      throw new Error("--budget takes a number of tokens, for example --budget 200k.");
    const objective = flag === null ? text : text.replace(flag[0], " ");
    return this.locked(scope.sessionId, async () => {
      const previous = await this.current(occ, scope);
      const result = model.create(previous, randomUUID(), objective, budget, this.now(), guided);
      if (!result.ok) throw new Error(result.reason);
      this.pending(scope.sessionId).tools = 0;
      await this.commit(occ, scope, previous, result.goal, false);
      return {
        ...this.summary(
          result.goal,
          `${guided ? "Guided goal started" : "Goal started"}: ${result.goal.objective.slice(0, 120)}`,
          "started",
        ),
        continuation: allowance(),
      };
    });
  }

  /** The two model tools. */
  async tool(
    handler: string,
    occ: string,
    scope: PluginHostScope,
    input: unknown,
  ): Promise<Summary> {
    const value = (input ?? {}) as {
      progressNote?: unknown;
      outcome?: unknown;
      evidence?: unknown;
    };
    const now = this.now();
    if (handler === "goal-complete") {
      const evidence = required(value.evidence, "evidence");
      return this.apply(
        occ,
        scope,
        "completed",
        (goal) => model.complete(goal, now, evidence),
        true,
      );
    }
    if (handler !== "goal-checkpoint") throw new Error("Unknown goal tool");
    const note = required(value.progressNote, "progressNote");
    if (value.outcome !== "checkpoint" && value.outcome !== "blocked")
      throw new Error("outcome must be checkpoint or blocked.");
    const blocked = value.outcome === "blocked";
    return this.apply(
      occ,
      scope,
      blocked ? "blocked" : "checkpointed",
      (goal) => (blocked ? model.block(goal, now, note) : model.checkpoint(goal, now, note)),
      true,
    );
  }

  /** `run.before_settle`: keep the agent working while the goal is active. */
  settle(occ: string, input: PluginControllerInput): Promise<PluginControllerOutput> {
    const { scope } = input;
    return this.locked(scope.sessionId, async () => {
      if (!input.attended && !(await this.io.continueUnattended(occ)))
        return { decision: "settle" };
      const goal = await this.current(occ, scope);
      const live = this.pending(scope.sessionId);
      const decision = model.decide(goal, { depth: input.depth, tools: live.tools }, this.now());
      if (decision.kind === "settle") return { decision: "settle" };
      await this.commit(occ, scope, goal, decision.goal);
      if (decision.kind === "stalled") return { decision: "settle" };
      live.tools = 0;
      live.continuedRun = scope.runId;
      const todos = input.openTodos.map((todo) => `- ${todo}`).join("\n");
      const instruction = todos
        ? `${decision.instruction}\nOpen todos:\n${todos}`.slice(0, 8192)
        : decision.instruction;
      return { decision: "continue", instruction, reason: decision.reason };
    });
  }

  /** `model.before_request`: the goal rides along with every request of the root run while it is open. */
  async instructions(
    occ: string,
    input: Extract<PluginTransformInput, { phase: "model.before_request" }>,
  ): Promise<PluginTransformOutput> {
    if (input.run.kind !== "root" || input.instructions.length >= MAX_HOOK_INSTRUCTIONS)
      return { status: "unchanged" };
    const { sessionId } = input.scope;
    const goal = this.known.has(sessionId)
      ? (this.known.get(sessionId) ?? null)
      : await this.locked(sessionId, () => this.current(occ, input.scope));
    if (goal === null || (goal.status !== "active" && goal.status !== "limited"))
      return { status: "unchanged" };
    return {
      status: "replaced",
      value: { instructions: [...input.instructions, model.standingPrompt(goal)] },
    };
  }

  /**
   * Observed events. Usage and tool events only count; a stopped or settled run saves what was
   * counted (nothing consults the settle hook after it, so waiting on the host is safe there).
   */
  async observe(occ: string, event: PluginObserverInput): Promise<void> {
    if (event.context.kind !== "operation") return;
    const { scope } = event.context;
    const live = this.pending(scope.sessionId);
    switch (event.phase) {
      case "model.usage":
        if (event.usage) live.tokens += model.tokensOf(event.usage);
        return;
      case "tool.finished":
        live.tools += 1;
        return;
      case "run.stopped":
        live.stopped = true;
        await this.locked(scope.sessionId, () => this.current(occ, scope)).catch(this.report);
        return;
      case "run.settled": {
        const extended = live.continuedRun === scope.runId;
        if (extended) live.continuedRun = null;
        await this.locked(scope.sessionId, async () => {
          const goal = await this.current(occ, scope);
          if (extended && goal?.status === "active" && event.outcome === "completed") {
            // The host stopped asking whether to continue (limit reached or not allowed): say so, pause.
            const paused = model.pause(
              goal,
              this.now(),
              "Paused: the turn limit was reached and the host did not allow more turns",
            );
            if (paused.ok) await this.commit(occ, scope, goal, paused.goal, false);
            await this.io.notice(
              occ,
              scope,
              "info",
              "Goal paused: the turn limit was reached. /goal resume asks you to allow more turns.",
            );
          }
        }).catch(this.report);
        return;
      }
      default:
    }
  }
}
