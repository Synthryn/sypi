import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type { PluginObserverInput, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { argvOf, discover, resolve, type Task } from "./discover.ts";
import { HostJobs, jobOf, type Notify } from "./host-jobs.ts";
import { Jobs, Refusal, type Job } from "./jobs.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import {
  argumentsOf,
  jobResult,
  lastRun,
  listResult,
  parse,
  refused,
  servicesResult,
} from "./tools.ts";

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

export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly configs = new Map<string, Configuration>();
  /** Sessions whose person opened /tasks, with the search they typed: their panel follows the tool calls. */
  private readonly opened = new Map<string, string>();
  /** The note computed for each request id: one request asks its hooks more than once. */
  private readonly notes = new Map<string, string>();
  private hostJobs: HostJobs | undefined;
  /** Clients attached to each session, counted from the host's attach and detach events. */
  private readonly attached = new Map<string, number>();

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
    this.jobs.stop(jobOf(id));
  }

  /**
   * `session.attached` / `session.detached`: when the last client leaves a session its tasks that
   * are not services are stopped (`endWithSession`). A session first seen leaving is left alone.
   */
  async observe(occurrenceId: string, event: PluginObserverInput): Promise<void> {
    if (event.context.kind !== "session") return;
    const session = event.context.sessionId;
    const count = this.attached.get(session) ?? 0;
    if (event.phase === "session.attached") this.attached.set(session, count + 1);
    else if (event.phase === "session.detached" && count > 0) {
      if (count > 1) return void this.attached.set(session, count - 1);
      this.attached.delete(session);
      const captured = await this.request("host.configuration.read", {
        instanceId: this.instance.instanceId,
        occurrenceId,
      });
      if (configuration(captured.configuration).endWithSession) this.jobs.endSession(session);
    }
  }

  /** Puts a task in the host's Jobs tray for a session; a host that refuses it leaves the task as it was. */
  private async show(
    occurrenceId: string,
    job: Job,
    config: Configuration,
    session: string,
    attach = false,
  ) {
    const host = this.hostJobs;
    if (!host || !config.hostJobs) return;
    const entry = host.effect(job, attach);
    try {
      await this.effect(occurrenceId, entry.effect);
      host.confirm(entry.id);
      job.shown.add(session);
    } catch {
      host.drop(entry.id);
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

  /**
   * The program and arguments to start instead of `argv`: the person's command rules applied,
   * approval asked and their sandbox wrapped round it.
   */
  private async launch(occurrenceId: string, argv: readonly string[]): Promise<readonly string[]> {
    try {
      const spec = { kind: "command.prepare", argv, cwd: this.workspace } as const;
      const value = (await this.effect(occurrenceId, spec, 120_000)) as {
        executable: string;
        argv: string[];
      };
      return [value.executable, ...value.argv];
    } catch (error) {
      throw new Refusal(error instanceof Error ? error.message : String(error));
    }
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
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
      services: this.jobs.services(),
      session: scope.sessionId,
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
        root: { ...root, children },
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
      if (!(error instanceof Refusal) || tool === "tasks.list" || tool === "tasks.services")
        throw error;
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
      const args = argumentsOf(input, ["name", "args", "background", "readyLog", "readyPort"]);
      const task = this.find(config, parse.name(args));
      const probe = parse.ready(args);
      const argv = argvOf(task, parse.args(args));
      const launch = await this.launch(occurrenceId, argv);
      const job = this.jobs.start(task, argv, config, scope.sessionId, null, launch);
      await this.show(occurrenceId, job, config, scope.sessionId);
      let ready: boolean | undefined;
      if (!parse.background(args)) {
        const ms = Math.min(config.waitSeconds * 1000, budget);
        if (probe === null) await this.jobs.wait(job.id, ms, signal);
        else ready = await this.jobs.waitReady(job.id, probe, ms, signal);
        // A cancelled call stops what it started; a task left running after the wait is the model's to follow.
        if (signal?.aborted) this.jobs.stop(job.id);
      }
      return this.report(occurrenceId, scope, config, job, ready);
    }
    if (tool === "tasks.services") {
      argumentsOf(input, []);
      if (!config.enabled) throw new Refusal("The task runner is turned off in its settings.");
      return servicesResult(this.jobs.services(), scope.sessionId, this.clock());
    }
    if (tool === "tasks.service")
      return this.service(occurrenceId, scope, config, input, budget, signal);
    const args = argumentsOf(input, ["job", "waitSeconds"]);
    const id = parse.job(args);
    const job = this.jobs.resolve(id, scope.sessionId);
    if (!job)
      throw new Refusal(
        `No task "${id}" was started in this session, and no service has that name.`,
      );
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

  /** `tasks.service`: names a running task a service, reattaches this session to one, or restarts one. */
  private async service(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
    budget: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const args = argumentsOf(input, ["action", "job", "name"]);
    const action = parse.action(args);
    if (!config.enabled) throw new Refusal("The task runner is turned off in its settings.");
    if (!config.services) throw new Refusal("Services are turned off in the task runner settings.");
    const ref = parse.job(args);
    const found = this.jobs.resolve(ref, scope.sessionId);
    if (!found) throw new Refusal(`No task or service "${ref}".`);
    let job = found;
    if (action === "name") this.jobs.promote(job.id, parse.serviceName(args), config);
    else if (job.service === null)
      throw new Refusal(`${job.id} is not a service. Name it first (action name).`);
    else if (action === "attach") {
      // A session shows a service in its Jobs tray once; a finished one has nothing to follow.
      if (job.status === "running" && !job.shown.has(scope.sessionId))
        await this.show(occurrenceId, job, config, scope.sessionId, true);
    } else {
      const name = job.service;
      // Asked before the stop, so a refusal leaves the service running.
      const launch = await this.launch(occurrenceId, job.argv);
      if (job.status === "running") {
        this.jobs.stop(job.id);
        await this.jobs.wait(job.id, Math.min(5000, budget), signal);
        if (job.status === "running") throw new Refusal(`${name} did not stop in time; try again.`);
        // The leader is gone, but a child that ignored the stop may still hold the port.
        this.jobs.reap(job.id);
      }
      job = this.jobs.start(
        { id: job.taskId, name: job.name },
        job.argv,
        config,
        scope.sessionId,
        name,
        launch,
      );
      // The old run is history; the name belongs to the new one.
      found.service = null;
      await this.show(occurrenceId, job, config, scope.sessionId);
    }
    return this.report(occurrenceId, scope, config, job);
  }

  private async report(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    job: Job,
    ready?: boolean,
  ) {
    // The caller is told how it ended by this very result.
    if (job.status !== "running") job.announced = true;
    await this.refreshPanel(occurrenceId, scope, config);
    return jobResult(job, this.clock(), ready);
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
        const argv = argvOf(task, []);
        const launch = await this.launch(occurrenceId, argv);
        const job = this.jobs.start(task, argv, config, scope.sessionId, null, launch);
        await this.show(occurrenceId, job, config, scope.sessionId);
        notice = `Started ${task.name} (${job.id}).`;
      } else if (verb === "stop") {
        const job = this.jobs.resolve(rest, scope.sessionId);
        notice =
          job && this.jobs.stop(job.id)
            ? `Stopping ${job.service ?? job.name} (${job.id}).`
            : "That task is not running.";
      } else if (verb === "serve") {
        const job = this.jobs.resolve(rest, scope.sessionId);
        if (!job) throw new Error("That task is not running.");
        // The panel has no text box for a name: the service is named after its task.
        this.jobs.promote(job.id, this.jobs.nameFor(job.name), config);
        notice = `${job.name} is now a service: it keeps running when you leave this session.`;
      } else if (verb === "attach" || verb === "restart") {
        await this.service(occurrenceId, scope, config, { action: verb, job: rest }, 5000);
        notice = verb === "attach" ? `Attached to ${rest}.` : `Restarted ${rest}.`;
      }
    } catch (error) {
      notice = `Not started: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.opened.set(scope.sessionId, filter);
    await this.publish(occurrenceId, scope, config, filter, notice);
    return { status: notice.slice(0, 256) };
  }
}
