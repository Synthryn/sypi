import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import { GitError } from "../../git/src/git.ts";
import { ACTIONS, applyAction, type Action } from "./actions.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { JobFeed, type Notify } from "./host-jobs.ts";
import { layoutLanes, type Row } from "./lanes.ts";
import { readLog } from "./log.ts";
import { graphPicture } from "./picture.ts";
import { graphLines } from "./text.ts";

/** A call or command the plugin turns down with words the person or the model can act on. */
export class Refusal extends Error {}

/** What a `git.graph` result may weigh: the host frame is 64 KiB, the rest is envelope. */
const TEXT_BUDGET = 52_000;

type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

function text(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new Refusal(`Invalid ${name}`);
  return value.trim();
}

/** The tools: the read-only graph and the approved change. */
export class Graph {
  private serial = 0;
  private notify: Notify | undefined;

  constructor(
    readonly host: Host,
    readonly workspace: string,
    private readonly dataDirectory: string,
    /** Seconds since the epoch; the tests set the clock. */
    readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  attachHost(notify: Notify): void {
    this.notify = notify;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled) throw new Refusal("The git graph is turned off in its settings.");
    return tool === "git.graph"
      ? this.graph(config, argumentsOf(input, ["range", "limit", "author", "path"]))
      : this.change(occurrenceId, config, argumentsOf(input, ["action", "commit"]));
  }

  private async graph(config: Configuration, args: Args): Promise<PluginHostJson> {
    const limit = args["limit"] ?? config.limit;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new Refusal("Invalid limit: a whole number from 1 to 500");
    const { commits, more } = await readLog(
      this.workspace,
      {
        range: text(args["range"], "range", 200) ?? "",
        author: text(args["author"], "author", 128) ?? "",
        path: text(args["path"], "path", 512) ?? "",
        skip: 0,
        limit,
      },
      config.scope,
    );
    let lines = graphLines(layoutLanes(commits), config, this.now());
    let truncated = false;
    while (Buffer.byteLength(JSON.stringify(lines.join("\n"))) > TEXT_BUDGET) {
      lines = lines.slice(0, Math.floor(lines.length * 0.8));
      truncated = true;
    }
    return {
      text: lines.length === 0 ? "(no commits)" : lines.join("\n"),
      count: lines.length,
      more: more || truncated,
      truncated,
    };
  }

  /** `git.graph.apply`: a refusal or a git failure is a result, not a failed call. */
  private async change(
    occurrenceId: string,
    config: Configuration,
    args: Args,
  ): Promise<PluginHostJson> {
    const given = args["action"];
    const commit = text(args["commit"], "commit", 200);
    if (typeof given !== "string" || !ACTIONS.includes(given as Action) || !commit)
      throw new Refusal("Invalid input");
    const action = given as Action;
    const jobId = `g${++this.serial}`;
    const feed = await this.register(occurrenceId, config, jobId, `git ${action} ${commit}`);
    const base = { job: jobId, action, commit };
    try {
      const outcome = await applyAction(this.workspace, action, commit, config);
      const verdict = outcome.ok
        ? "done"
        : outcome.aborted
          ? "stopped by a conflict and undone"
          : `failed (exit ${outcome.exitCode})`;
      const shown = `${action} ${commit}: ${verdict}.${outcome.text === "" ? "" : `\n${outcome.text}`}`;
      feed?.output(`${shown}\n`);
      feed?.end(outcome.ok ? "exited" : "failed", outcome.exitCode);
      return { ...base, ...outcome, text: shown };
    } catch (error) {
      if (!(error instanceof GitError) || error.effects === "unknown") {
        feed?.end("failed", null);
        throw error;
      }
      const shown = `${action} ${commit}: ${error.message}`;
      feed?.output(`${shown}\n`);
      feed?.end("failed", null);
      return { ...base, ok: false, exitCode: null, aborted: false, text: shown };
    }
  }

  /** Puts the change in the host's Jobs tray; a host that refuses leaves it as it was. */
  private async register(
    occurrenceId: string,
    config: Configuration,
    jobId: string,
    title: string,
  ): Promise<JobFeed | undefined> {
    const notify = this.notify;
    if (!notify || !config.hostJobs) return undefined;
    try {
      // Not stoppable: a half-done cherry-pick or revert is worse than a finished one.
      await this.host.effect(occurrenceId, {
        kind: "job.register",
        jobId,
        title: title.slice(0, 128),
        stoppable: false,
      });
      return new JobFeed(jobId, notify);
    } catch {
      return undefined;
    }
  }

  /** Draws the rows into the plugin's data folder; only the newest few pictures stay. */
  picture(rows: readonly Row[], config: Configuration, selected: string | undefined): string {
    const directory = join(this.dataDirectory, "graph");
    mkdirSync(directory, { recursive: true });
    const name = `graph-${String(Date.now()).padStart(15, "0")}-${++this.serial}.png`;
    const path = join(directory, name);
    writeFileSync(path, graphPicture(rows, config, this.now(), selected).png);
    const old = readdirSync(directory)
      .filter((file) => file.startsWith("graph-"))
      .toSorted();
    for (const file of old.slice(0, Math.max(0, old.length - config.keepImages)))
      rmSync(join(directory, file), { force: true });
    return path;
  }
}
