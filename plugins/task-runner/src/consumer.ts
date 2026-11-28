import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { argvOf, discover, resolve, type Task } from "./discover.ts";
import { HostJobs, type Notify } from "./host-jobs.ts";
import { Jobs, Refusal, type Job } from "./jobs.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import { argumentsOf, jobResult, lastRun, listResult, parse, refused } from "./tools.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };
const MAX_ANNOUNCED = 8;
/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;

/** The tools, the /tasks command and its panel, and the request hook. */
export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly configs = new Map<string, Configuration>();
  /** Sessions whose person opened /tasks, with the search they typed: their panel follows the tool calls. */
  private readonly opened = new Map<string, string>();
  /** The note computed for each request id: one request asks its hooks more than once. */
  private readonly notes = new Map<string, string>();
  private hostJobs: HostJobs | undefined;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    readonly jobs = new Jobs(workspace),
    private readonly clock: () => number = Date.now,
  ) {}

  /** Lets tasks show in the host's Jobs tray: `notify` sends the host a report on a task. */
  attachHost(notify: Notify): void {
    const host = new HostJobs(notify);
    this.hostJobs = host;
    this.jobs.onOutput = (job, text) => host.output(job.id, text);
    this.jobs.onEnd = (job) => host.end(job);
  }

  /** The person stopped a task in the host's Jobs tray. */
  stopFromHost(id: string): void {
    this.jobs.stop(id);
  }

  /** Puts a started task in the host's Jobs tray; a host that refuses it leaves the task as it was. */
  private async show(occurrenceId: string, job: Job, config: Configuration) {
    const host = this.hostJobs;
    if (!host || !config.hostJobs) return;
    try {
      await this.effect(occurrenceId, host.effect(job));
      host.confirm(job.id);
    } catch {
      host.drop(job.id);
    }
  }

  /** The package settings admitted for the occurrence, read once per configuration revision. */
  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.configs.size > 16) this.configs.clear();
    this.configs.set(scope.configRevision, config);
    return config;
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    filter: string,
    notice: string,
  ) {
    const children = panelChildren({
      tasks: discover(this.workspace, config),
      jobs: this.jobs.list(scope.sessionId),
      last: (id) => this.jobs.last(id),
      config,
      filter,
      notice,
      now: this.clock(),
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: (notice === "" ? IDLE : notice).slice(0, 1024) },
        root: { ...root, children } as never,
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Shows the panel again after a tool call changed what it tells, if the person has it open. */
  private async refreshPanel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const filter = this.opened.get(scope.sessionId);
    if (filter === undefined) return;
    try {
      await this.publish(occurrenceId, scope, config, filter, "");
    } catch {
      // The task already ran; a stale panel must not turn its result into a failure.
    }
  }

  /** The tasks a call may name, or the reason it may not run anything. */
  private find(config: Configuration, name: string): Task {
    if (!config.enabled) throw new Refusal("The task runner is turned off in its settings.");
    const found = resolve(discover(this.workspace, config), name);
    if ("task" in found) return found.task;
    throw new Refusal(
      found.candidates.length === 0
        ? `No task "${name}". Use tasks.list for the project's tasks.`
        : `Several tasks are named "${name}": ${found.candidates.join(", ")}. Use one of these ids.`,
    );
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Refusal("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    try {
      return await this.run(occurrenceId, scope, config, tool, input, remainingMs, signal);
    } catch (error) {
      if (!(error instanceof Refusal) || tool === "tasks.list") throw error;
      return refused(error.message);
    }
  }

  private async run(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const budget = Math.max(0, remainingMs - MARGIN_MS);
    if (tool === "tasks.list") {
      const args = argumentsOf(input, ["source", "filter"]);
      if (!config.enabled) throw new Refusal("The task runner is turned off in its settings.");
      return listResult(
        discover(this.workspace, config),
        config,
        (id) => this.jobs.last(id),
        this.clock(),
        parse.source(args),
        parse.filter(args),
      );
    }
    if (tool === "tasks.run") {
      const args = argumentsOf(input, ["name", "args", "background"]);
      const task = this.find(config, parse.name(args));
      const job = this.jobs.start(task, argvOf(task, parse.args(args)), config, scope.sessionId);
      await this.show(occurrenceId, job, config);
      if (!parse.background(args)) {
        await this.jobs.wait(job.id, Math.min(config.waitSeconds * 1000, budget), signal);
        // A cancelled call stops what it started; a task left running after the wait is the model's to follow.
        if (signal?.aborted) this.jobs.stop(job.id);
      }
      return this.report(occurrenceId, scope, config, job);
    }
    const args = argumentsOf(input, ["job", "waitSeconds"]);
    const id = parse.job(args);
    const job = this.jobs.get(id);
    if (!job || job.session !== scope.sessionId)
      throw new Refusal(`No task "${id}" was started in this session.`);
    if (tool === "tasks.stop") {
      if (!this.jobs.stop(job.id))
        throw new Refusal(`${job.id} is not running (${lastRun(job, this.clock())}).`);
      await this.jobs.wait(job.id, Math.min(5000, budget), signal);
    } else {
      const wait = (parse.waitSeconds(args) ?? 0) * 1000;
      await this.jobs.wait(job.id, Math.min(wait, budget), signal);
    }
    return this.report(occurrenceId, scope, config, job);
  }

  private async report(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    job: Job,
  ) {
    // The caller is told how it ended by this very result.
    if (job.status !== "running") job.announced = true;
    await this.refreshPanel(occurrenceId, scope, config);
    return jobResult(job, this.clock());
  }

  /** `model.before_request`: tells the model about tasks that ended while it was busy elsewhere. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request") return UNCHANGED;
    try {
      const key = JSON.stringify([input.scope.sessionId, input.scope.runId, input.requestId]);
      let note = this.notes.get(key);
      if (note === undefined) {
        const config = await this.settings(occurrenceId, input.scope);
        note = config.announceFinished ? this.announce(input.scope.sessionId) : "";
        this.notes.set(key, note);
        if (this.notes.size > 32) this.notes.delete(this.notes.keys().next().value as string);
      }
      return note === "" || input.instructions.length >= 128
        ? UNCHANGED
        : { status: "replaced", value: { instructions: [...input.instructions, note] } };
    } catch {
      // A broken setting is reported by /tasks; the request must not suffer.
      return UNCHANGED;
    }
  }

  private announce(session: string): string {
    const ended = this.jobs
      .list(session)
      .filter((job) => job.status !== "running" && !job.announced)
      .slice(0, MAX_ANNOUNCED);
    for (const job of ended) job.announced = true;
    return ended
      .map(
        (job) =>
          `Background task ${job.id} (${job.command}) ${lastRun(job, this.clock())}. Use tasks.output with job ${job.id} for its output.`,
      )
      .join("\n");
  }

  /** `/tasks [search]`: shows the panel; the text filters the list. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 128)
    )
      throw new Error("Use /tasks [search]");
    const filter = typeof argument === "string" ? argument.trim() : "";
    this.opened.set(scope.sessionId, filter);
    const config = await this.settings(occurrenceId, scope);
    await this.publish(occurrenceId, scope, config, filter, "");
    return { status: "shown" };
  }

  /** A press or a typed search in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    let filter = this.opened.get(scope.sessionId) ?? "";
    let notice = "That action is no longer available.";
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    try {
      if (value.kind === "input" && nodeId === "search") {
        filter = value.text.trim().slice(0, 128);
        notice = "";
      } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
      else if (verb === "refresh") notice = "";
      else if (verb === "run") {
        const task = this.find(config, rest);
        const job = this.jobs.start(task, argvOf(task, []), config, scope.sessionId);
        await this.show(occurrenceId, job, config);
        notice = `Started ${task.name} (${job.id}).`;
      } else if (verb === "stop") {
        const job = this.jobs.get(rest);
        notice =
          job && job.session === scope.sessionId && this.jobs.stop(job.id)
            ? `Stopping ${job.name} (${job.id}).`
            : "That task is not running.";
      }
    } catch (error) {
      notice = `Not started: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.opened.set(scope.sessionId, filter);
    await this.publish(occurrenceId, scope, config, filter, notice);
    return { status: notice.slice(0, 256) };
  }
}
