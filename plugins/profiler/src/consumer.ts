import { readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { JobFeed, type Notify } from "./host-jobs.ts";
import { ProfileError, type Profile } from "./model.ts";
import { parseProfile } from "./parse.ts";
import { failed, report, type Report } from "./report.ts";
import { infer, KINDS, launch, Refusal, words, type Kind, type Launch } from "./run.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;

/** The tools and the commands: profile a command, read a profile file. */
export class Profiler {
  private serial = 0;
  private notify: Notify | undefined;
  /** Runs in flight by host job id, so the Jobs tray's stop can cancel one. */
  private readonly running = new Map<string, AbortController>();
  /** The newest report of each session, for the panel. */
  readonly last = new Map<string, Report>();

  constructor(
    readonly host: Host,
    private readonly workspace: string,
    private readonly dataDirectory: string,
  ) {}

  attachHost(notify: Notify): void {
    this.notify = notify;
  }

  /** The person stopped a run in the host's Jobs tray. */
  stopFromHost(jobId: string): void {
    this.running.get(jobId)?.abort();
  }

  stopAll(): void {
    for (const controller of this.running.values()) controller.abort();
  }

  /** `profile.run` and `profile.read`; a refusal or a problem with the profile is a result, not a failed call. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<Report> {
    const config = await this.host.settings(occurrenceId, scope);
    return this.guard(tool === "profile.run" ? "run" : "read", async () => {
      if (!config.enabled) throw new Refusal("The profiler is turned off in its settings.");
      const args = argumentsOf(input, tool === "profile.run" ? ["command", "kind"] : ["file"]);
      if (tool === "profile.read") return this.read(config, text(args["file"], "file", 1024));
      const kind = args["kind"];
      if (kind !== undefined && !KINDS.includes(kind as Kind)) throw new Refusal("Invalid kind");
      return this.run(
        occurrenceId,
        config,
        text(args["command"], "command", 1024),
        kind as Kind | undefined,
        remainingMs,
        signal,
      );
    });
  }

  async guard(kind: string, work: () => Promise<Report>): Promise<Report> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal || error instanceof ProfileError)
        return failed(error.message, kind);
      throw error;
    }
  }

  /** Reads a profile file of the workspace or of this plugin's own folder. */
  read(config: Configuration, file: string): Promise<Report> {
    return this.guard("read", async () => {
      const path = this.allowed(file);
      const size = statSync(path).size;
      if (size > config.maxFileMegabytes * 1_048_576)
        throw new Refusal(
          `${basename(path)} is ${Math.ceil(size / 1_048_576)} MB; the limit is ${config.maxFileMegabytes} MB (a setting).`,
        );
      const profile = parseProfile(readFileSync(path), { idle: config.includeIdle });
      const directory = this.newRun(config);
      return report(
        profile,
        {
          kind: "file",
          title: basename(path),
          file: path,
          exitCode: null,
          durationMs: 0,
          output: "",
          directory,
        },
        config,
      );
    });
  }

  /** The real path of a file under the workspace or the data folder; anything else is refused. */
  private allowed(file: string): string {
    const wanted = isAbsolute(file) ? file : join(this.workspace, file);
    let real: string;
    try {
      real = realpathSync(wanted);
    } catch {
      throw new Refusal(`No file ${file}.`);
    }
    const roots = [this.workspace, this.dataDirectory].map((root) => {
      try {
        return realpathSync(root);
      } catch {
        return root;
      }
    });
    const inside = roots.some((root) => {
      const rel = relative(root, real);
      return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
    });
    if (!inside)
      throw new Refusal("Only files in the workspace or the profiler's own folder can be read.");
    if (!statSync(real).isFile()) throw new Refusal(`${file} is not a file.`);
    return real;
  }

  /** A fresh run folder in the data folder; the oldest beyond `keepRuns` are removed. */
  private newRun(config: Configuration): string {
    const runs = join(this.dataDirectory, "runs");
    const now = new Date();
    const stamp = now.toISOString().replace(/\D/gu, "").slice(0, 17);
    const directory = join(runs, `${stamp}-${++this.serial}`);
    try {
      const old = readdirSync(runs).toSorted();
      for (const name of old.slice(0, Math.max(0, old.length - config.keepRuns + 1)))
        rmSync(join(runs, name), { recursive: true, force: true });
    } catch {
      // No runs yet.
    }
    return directory;
  }

  async run(
    occurrenceId: string,
    config: Configuration,
    command: string,
    wanted: Kind | undefined,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<Report> {
    const argv = words(command);
    if (argv.length === 0) throw new Refusal("Give a command to profile.");
    const kind = wanted ?? infer(argv);
    const directory = this.newRun(config);
    const jobId = `p${this.serial}`;
    const own = new AbortController();
    this.running.set(jobId, own);
    const feed = await this.register(occurrenceId, config, jobId, command);
    const started = Date.now();
    try {
      const done = await launch(kind, argv, {
        workspace: this.workspace,
        directory,
        config,
        signal: AbortSignal.any([signal, own.signal]),
        budgetMs: Math.max(1000, Math.min(config.timeoutSeconds * 1000, remainingMs - MARGIN_MS)),
        onOutput: (chunk) => feed?.output(chunk),
      });
      const { ended } = done;
      feed?.end(
        ended.timedOut
          ? "timed_out"
          : ended.stopped
            ? "cancelled"
            : ended.missing !== undefined
              ? "failed"
              : "exited",
        ended.code,
      );
      return this.outcome(kind, command, directory, done, Date.now() - started, config);
    } catch (error) {
      feed?.end("failed", null);
      throw error;
    } finally {
      this.running.delete(jobId);
    }
  }

  /** Puts the run in the host's Jobs tray; a host that refuses leaves the run as it was. */
  private async register(
    occurrenceId: string,
    config: Configuration,
    jobId: string,
    command: string,
  ): Promise<JobFeed | undefined> {
    const notify = this.notify;
    if (!notify || !config.hostJobs) return undefined;
    try {
      await this.host.effect(occurrenceId, {
        kind: "job.register",
        jobId,
        title: `profile: ${command}`.slice(0, 128),
        stoppable: true,
      });
      return new JobFeed(jobId, notify);
    } catch {
      return undefined;
    }
  }

  private outcome(
    kind: Kind,
    command: string,
    directory: string,
    done: Launch,
    durationMs: number,
    config: Configuration,
  ): Report {
    const { ended } = done;
    const extra = { exitCode: ended.code, durationMs, output: ended.output };
    if (ended.missing !== undefined)
      return failed(
        `${ended.missing} is not installed or not on PATH, so ${kind} cannot profile.`,
        kind,
        extra,
      );
    const why = ended.timedOut
      ? "The command ran past the time limit (a setting) and was stopped"
      : ended.stopped
        ? "The run was stopped"
        : `The command ended (exit ${ended.code ?? ended.signal ?? "?"})`;
    let best: { profile: Profile; file: string } | undefined;
    let problem = "";
    for (const file of done.files.slice(0, 6)) {
      try {
        const profile = parseProfile(readFileSync(file), {
          idle: config.includeIdle,
          sampleUs: done.sampleUs,
        });
        if (!best || profile.total > best.profile.total) best = { profile, file };
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
    }
    if (!best)
      return failed(
        `${why} without a usable ${kind} profile${problem === "" ? "" : `: ${problem.replace(/\.$/u, "")}`}. ${hint(kind)}`,
        kind,
        extra,
      );
    return report(
      best.profile,
      { kind, title: command, file: best.file, ...extra, directory },
      config,
    );
  }
}

function hint(kind: Kind): string {
  switch (kind) {
    case "node-cpu":
    case "node-heap":
      return "The command must start node and let it exit by itself; a profile is written when the process ends.";
    case "python":
      return "py-spy must be installed; on macOS it needs root to attach.";
    case "perf":
      return "perf must be installed and allowed to record (perf_event_paranoid).";
    case "sample":
      return "The command must still be running when sampling starts; try a longer-running command.";
    case "go":
      return "Use a single package: go test -cpuprofile does not work across several.";
  }
}

type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

function text(value: unknown, name: string, max: number): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > max ||
    value.includes("\0")
  )
    throw new Refusal(`Invalid ${name}`);
  return value.trim();
}
