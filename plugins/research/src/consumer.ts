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
import { offer } from "./children.ts";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root, TOOL, VIEW } from "./declarations.ts";
import { research, type Progress } from "./engine.ts";
import { listReports, saveReport } from "./files.ts";
import { HostJobs, type Notify } from "./host-jobs.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import { fit, reportName } from "./report.ts";
import { newSession, type Session } from "./session.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };
/** Headroom the host keeps for its own reply, so a research ends before the call's deadline. */
const MARGIN_MS = 20000;
const MAX_QUESTION = 2000;

const refused = (text: string): PluginHostJson => ({
  text,
  complete: false,
  sources: 0,
  saved: "",
});
/** The call may lower what the settings allow, never raise it. */
const lower = (given: unknown, ceiling: number) =>
  typeof given === "number" && Number.isSafeInteger(given) && given >= 1
    ? Math.min(given, ceiling)
    : ceiling;

/** The research tool, the /research command and its panel, and the hook that points the agent at the tool. */
export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly configs = new Map<string, Configuration>();
  private readonly sessions = new Map<string, Session>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly jobs = new Map<string, AbortController>();
  private hostJobs: HostJobs | undefined;
  private serial = 0;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly data: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Lets researches show in the host's Jobs tray: `notify` sends the host a report on one. */
  attachHost(notify: Notify): void {
    this.hostJobs = new HostJobs(notify);
  }

  /** The person stopped a research in the host's Jobs tray. */
  stopFromHost(id: string): void {
    this.jobs.get(id)?.abort();
  }

  private session(id: string): Session {
    let session = this.sessions.get(id);
    if (!session) {
      if (this.sessions.size >= 32)
        for (const [key, old] of this.sessions) if (!old.running) this.sessions.delete(key);
      session = newSession();
      this.sessions.set(id, session);
    }
    return session;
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

  private async publish(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope.sessionId);
    const children = panelChildren({
      config,
      armed: session.armed,
      question: session.question,
      progress: session.progress,
      running: session.running,
      elapsedMs: (session.endedAt ?? this.clock()) - session.startedAt,
      report: session.report,
      savedPath: session.savedPath,
      // One more than shown: the report just written is drawn above, not in the list.
      saved: listReports(this.data, config.reportsShown + 1),
      notice: session.notice,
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
        fallback: {
          kind: "text",
          text: (session.notice === "" ? IDLE : session.notice).slice(0, 1024),
        },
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

  /** Redraws the panel for progress; a redraw asked for during one is merged into a single next one. */
  private refresh(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const key = scope.sessionId;
    const running = this.inflight.get(key);
    if (running) {
      this.again.add(key);
      return running;
    }
    const run = (async () => {
      do {
        this.again.delete(key);
        // The research itself must not fail because a panel could not be drawn.
        await this.publish(occurrenceId, scope, config).catch(() => undefined);
      } while (this.again.has(key));
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    invocationId: string,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (tool !== TOOL) throw new Error(`Unknown tool ${tool}`);
    const config = await this.settings(occurrenceId, scope);
    return this.report(occurrenceId, scope, config, input, remainingMs, invocationId, signal);
  }

  private async report(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
    remainingMs: number,
    invocationId: string,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (!config.enabled) return refused("Research is turned off in the package settings.");
    const args = (input ?? {}) as Record<string, unknown>;
    const question = typeof args["question"] === "string" ? args["question"].trim() : "";
    if (question === "" || question.length > MAX_QUESTION)
      throw new Error(`question must be 1 to ${MAX_QUESTION} characters`);
    const session = this.session(scope.sessionId);
    if (session.running)
      return refused("A research is already running in this session; wait for its report.");
    const picked = await offer(
      (spec) => this.effect(occurrenceId, spec),
      scope.runId,
      invocationId,
      config,
    );
    if ("problem" in picked) {
      session.notice = picked.problem;
      await this.refresh(occurrenceId, scope, config);
      return refused(picked.problem);
    }
    const controller = new AbortController();
    Object.assign(session, {
      armed: undefined,
      question,
      progress: undefined,
      running: true,
      startedAt: this.clock(),
      endedAt: undefined,
      report: undefined,
      savedPath: undefined,
      notice: "",
      stop: () => controller.abort(),
    });
    signal?.addEventListener("abort", () => controller.abort(), { once: true });
    if (signal?.aborted) controller.abort();
    const jobId = await this.register(occurrenceId, question, controller, config);
    let status: "exited" | "failed" | "cancelled" | "timed_out" = "failed";
    let narrated = "";
    try {
      const result = await research({
        question,
        depth: lower(args["depth"], config.depth),
        breadth: lower(args["breadth"], config.breadth),
        maxSources: lower(args["maxSources"], config.maxSources),
        budgetMs: Math.min(config.budgetSeconds * 1000, Math.max(5000, remainingMs - MARGIN_MS)),
        writeSummary: config.writeSummary,
        children: picked.children,
        signal: controller.signal,
        onProgress: (progress) => {
          session.progress = progress;
          const line = this.narrate(progress);
          if (jobId && line !== narrated) this.hostJobs?.output(jobId, `${(narrated = line)}\n`);
          void this.refresh(occurrenceId, scope, config);
        },
      });
      session.report = result;
      session.progress = result.progress;
      const { stop } = result.progress;
      status = stop === "cancelled" ? "cancelled" : stop === "budget" ? "timed_out" : "exited";
      if (config.saveReports)
        try {
          session.savedPath = saveReport(
            this.data,
            reportName(question, new Date(this.clock())),
            result.markdown,
          );
        } catch (error) {
          session.notice = `The report could not be saved: ${String(error).slice(0, 200)}`;
        }
      const saved = session.savedPath ?? "";
      const body = fit(result.markdown, config.resultChars);
      const text = saved === "" ? body : `${body}\n\n(Full report saved at ${saved})`;
      return { text, complete: result.complete, sources: result.sources.length, saved };
    } finally {
      session.running = false;
      session.endedAt = this.clock();
      session.stop = undefined;
      if (jobId) this.endJob(jobId, status);
      await this.refresh(occurrenceId, scope, config);
    }
  }

  private narrate(progress: Progress): string {
    const done = progress.subs.filter((sub) => sub.state === "done").length;
    const running = progress.subs.find((sub) => sub.state === "running");
    return `${progress.phase}: ${done}/${progress.subs.length} answered${running ? `; researching "${running.question.slice(0, 80)}"` : ""}`;
  }

  /** Puts the research in the host's Jobs tray; a host that refuses it leaves the research as it was. */
  private async register(
    occurrenceId: string,
    question: string,
    controller: AbortController,
    config: Configuration,
  ): Promise<string | undefined> {
    const host = this.hostJobs;
    if (!host || !config.hostJobs) return undefined;
    const jobId = `research-${++this.serial}`;
    try {
      await this.effect(occurrenceId, host.effect(jobId, `Research: ${question}`));
      host.confirm(jobId);
      this.jobs.set(jobId, controller);
      return jobId;
    } catch {
      host.drop(jobId);
      return undefined;
    }
  }

  private endJob(jobId: string, status: "exited" | "failed" | "cancelled" | "timed_out") {
    this.jobs.delete(jobId);
    this.hostJobs?.end(jobId, status);
  }

  /** `model.before_request`: while a question is armed, points the agent at the research tool. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request" || input.run.kind !== "root") return UNCHANGED;
    try {
      const armed = this.sessions.get(input.scope.sessionId)?.armed;
      if (armed === undefined || input.instructions.length >= 128) return UNCHANGED;
      const config = await this.settings(occurrenceId, input.scope);
      if (!config.enabled) return UNCHANGED;
      const note = `The user asked for deep research with /research. Call the research report tool (${TOOL}) exactly once with question ${JSON.stringify(armed)}, before searching or reading anything yourself. Then answer from the report it returns and keep its numbered citations [n].`;
      return { status: "replaced", value: { instructions: [...input.instructions, note] } };
    } catch {
      // A broken setting is reported by /research; the request must not suffer.
      return UNCHANGED;
    }
  }

  /** `/research <question>` arms a question; `cancel` drops it; nothing shows the panel. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > MAX_QUESTION)
    )
      throw new Error("Use /research <question>");
    const text = typeof argument === "string" ? argument.trim() : "";
    const config = await this.settings(occurrenceId, scope);
    const session = this.session(scope.sessionId);
    if (text.toLowerCase() === "cancel") {
      session.armed = undefined;
      session.notice = "Dropped the armed question.";
    } else if (text !== "") {
      session.armed = text;
      session.notice = config.enabled ? "" : "Research is turned off in the package settings.";
    } else session.notice = "";
    await this.publish(occurrenceId, scope, config);
    return { status: session.armed === undefined ? "shown" : "armed" };
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const session = this.session(scope.sessionId);
    session.notice = "That action is no longer available.";
    if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") session.notice = "";
    else if (nodeId === "disarm") {
      session.armed = undefined;
      session.notice = "Dropped the armed question.";
    } else if (nodeId === "stop") {
      session.notice = session.stop ? "Stopping the research." : "No research is running.";
      session.stop?.();
    }
    await this.publish(occurrenceId, scope, config);
    return { status: session.notice.slice(0, 256) };
  }
}
