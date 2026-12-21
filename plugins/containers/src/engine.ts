import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { argvOf, cliEnv, display, exec, findRuntime, Refusal, type Outcome } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { containers, type Container } from "./parse.ts";
import { PLANNERS, type Plan } from "./plans.ts";
import { failure, printed, type Result } from "./result.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;

export interface Counts {
  readonly running: number;
  readonly total: number;
  readonly unhealthy: number;
}
export const countOf = (list: readonly Container[]): Counts => ({
  running: list.filter((c) => c.state === "running").length,
  total: list.length,
  unhealthy: list.filter((c) => c.unhealthy).length,
});

/** Runs container client commands in the workspace. */
export class Engine {
  constructor(readonly workspace: string) {}

  /** The plan a tool call comes to; throws a Refusal for anything the schema or the settings do not allow. */
  plan(tool: string, input: PluginHostJson, config: Configuration): Plan {
    if (!config.enabled) throw new Refusal("The containers plugin is turned off in its settings.");
    const planner = PLANNERS[tool];
    if (!planner) throw new Error("Unknown handler");
    return planner(input, { config, workspace: this.workspace });
  }

  /** The complete command line of a plan, as it will run and as it is shown. */
  command(plan: Plan, config: Configuration): { argv: string[]; shown: string } {
    const argv = argvOf(findRuntime(config), config, plan.args);
    return { argv, shown: display(argv) };
  }

  raw(
    argv: readonly string[],
    config: Configuration,
    options: {
      change: boolean;
      merge: boolean;
      remainingMs?: number | undefined;
      signal?: AbortSignal | undefined;
    },
  ): Promise<Outcome> {
    const seconds = options.change ? config.actionTimeoutSeconds : config.timeoutSeconds;
    return exec(argv, {
      cwd: this.workspace,
      env: cliEnv(config),
      timeoutMs: Math.min(
        seconds * 1000,
        Math.max(1000, (options.remainingMs ?? Infinity) - MARGIN_MS),
      ),
      maxBytes: config.outputBytes,
      merge: options.merge,
      signal: options.signal,
    });
  }

  /** Runs a plan to the end and shapes what it printed; a failing command is a failure result. */
  async run(
    plan: Plan,
    config: Configuration,
    remainingMs?: number,
    signal?: AbortSignal,
  ): Promise<Result> {
    const { argv, shown } = this.command(plan, config);
    const outcome = await this.raw(argv, config, {
      change: plan.change,
      merge: plan.merge,
      remainingMs,
      signal,
    });
    if (outcome.code !== 0 || outcome.timedOut || outcome.aborted) return failure(shown, outcome);
    try {
      return plan.shape(outcome, shown);
    } catch {
      return printed(
        "output",
        "The client printed something this plugin could not read.",
        shown,
        outcome.stdout,
        outcome,
      );
    }
  }

  /** Every container (stopped ones too), or why they cannot be listed. */
  async snapshot(config: Configuration, signal?: AbortSignal): Promise<Container[]> {
    const argv = argvOf(findRuntime(config), config, ["ps", "-a", "--format", "{{json .}}"]);
    const outcome = await this.raw(argv, config, { change: false, merge: false, signal });
    if (outcome.code !== 0 || outcome.timedOut)
      throw new Refusal(failure(display(argv), outcome).summary);
    return containers(outcome.stdout);
  }
}
