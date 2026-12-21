import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { HostJobs, Jobs, Refusal, type Notify } from "./jobs.ts";
import { everything, interactionsOf, type Drawn } from "./nodes.ts";
import { NAME_BYTES, panelChildren, type View } from "./panel.ts";
import { mask, Scanner, type Scan } from "./scan.ts";
import {
  ACTIONS,
  argumentsOf,
  jobResult,
  parseApply,
  plan,
  refused,
  statusResult,
  type Action,
} from "./tools.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;
const HANDOFF_MS = 15_000;
/** How long a cancelled call waits for the command it stopped to end. */
const STOP_MS = 5000;
const OFF = "Database migrations are turned off in the package settings.";
const USAGE =
  "Use /migrate, /migrate apply, /migrate rollback or /migrate create <name> (add --confirm-production for a production database)";
const CONFIRM = "--confirm-production";

/** The tools, the /migrate command and its panel. */
export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly revisions = new Map<string, string>();
  /** Sessions whose person opened /migrate, with what they chose: the panel follows the runs. */
  private readonly views = new Map<string, View>();
  private hostJobs: HostJobs | undefined;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly drawn: Drawn = everything,
    readonly scanner = new Scanner(workspace),
    readonly jobs = new Jobs(workspace),
    private readonly clock: () => number = Date.now,
  ) {
    jobs.onOutput = (job, text) => this.hostJobs?.output(job.id, text);
    jobs.onEnd = (job) => {
      // The status says something different now.
      this.scanner.invalidate();
      this.hostJobs?.end(job);
    };
  }

  /** Lets runs show in the host's Jobs tray: `notify` sends the host a report on a job. */
  attachHost(notify: Notify): void {
    this.hostJobs = new HostJobs(notify);
  }

  /** The person stopped a run in the host's Jobs tray. */
  stopFromHost(id: string): void {
    this.jobs.stop(id);
  }

  /** Puts a started job in the host's Jobs tray; a host that refuses it leaves the job as it was. */
  private async show(occurrenceId: string, id: string, config: Configuration) {
    const host = this.hostJobs;
    const job = this.jobs.get(id);
    if (!host || !job || !config.hostJobs) return;
    try {
      await this.effect(occurrenceId, host.effect(job));
      host.confirm(id);
    } catch {
      host.drop(id);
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

  private viewOf(session: string): View {
    const known = this.views.get(session);
    if (known) return known;
    const fresh: View = { offset: null, selected: "", name: "" };
    this.views.set(session, fresh);
    return fresh;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    scan: Scan,
    notice: string,
  ) {
    const children = panelChildren({
      scan,
      view: this.viewOf(scope.sessionId),
      config,
      root: this.workspace,
      drawn: this.drawn,
      notice,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const text = (notice === "" ? IDLE : notice).slice(0, 1024);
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
        fallback: { kind: "text", text },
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

  /** The panel's own scan: a failing tool must still draw a panel saying so. */
  private async show_panel(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
    force = false,
    signal?: AbortSignal,
  ) {
    const scan = await this.scanner.scan(config, { force, ...(signal ? { signal } : {}) });
    await this.publish(occurrenceId, scope, config, scan, notice);
  }

  /** Draws the panel again after a run changed what it tells, if the person has it open. */
  private async refreshPanel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.views.has(scope.sessionId)) return;
    try {
      await this.show_panel(occurrenceId, scope, config, "");
    } catch {
      // The command already ran; a stale panel must not turn its result into a failure.
    }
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
      if (!config.enabled) throw new Refusal(OFF);
      if (tool === "migrations.status") {
        const args = argumentsOf(input, ["refresh"]);
        if (args["refresh"] !== undefined && typeof args["refresh"] !== "boolean")
          throw new Refusal("refresh must be true or false");
        return statusResult(
          await this.scanner.scan(config, {
            force: args["refresh"] === true,
            ...(signal ? { signal } : {}),
          }),
          config,
        );
      }
      return await this.apply(
        occurrenceId,
        scope,
        config,
        input,
        Math.max(0, remainingMs - MARGIN_MS),
        signal,
      );
    } catch (error) {
      if (!(error instanceof Refusal) || tool === "migrations.status") throw error;
      return refused(error.message);
    }
  }

  private async apply(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
    budget: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const request = parseApply(argumentsOf(input, ["action", "name", "confirmProduction"]));
    const scan = await this.scanner.scan(config, signal ? { signal } : {});
    const command = plan(scan, request, config, this.workspace);
    const job = this.jobs.start(request.action, command, config, scope.sessionId, (text) =>
      mask(text, scan.target),
    );
    await this.show(occurrenceId, job.id, config);
    await this.jobs.wait(job.id, Math.min(config.waitSeconds * 1000, budget), signal);
    // A cancelled call stops what it started; a run left going after the wait goes on in the Jobs tray.
    if (signal?.aborted && this.jobs.stop(job.id)) await this.jobs.wait(job.id, STOP_MS);
    await this.refreshPanel(occurrenceId, scope, config);
    return jobResult(job, this.clock());
  }

  /**
   * `/migrate` shows the panel; `/migrate apply|rollback|create <name> [--confirm-production]` hands the run
   * to `migrations.apply` as a run of its own: the tool's approval prompt, guard, limits and job apply.
   */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 256)
    )
      throw new Error(USAGE);
    const words = (typeof argument === "string" ? argument.trim() : "")
      .split(/\s+/u)
      .filter(Boolean);
    const confirm = words.includes(CONFIRM);
    const [verb = "", ...rest] = words.filter((word) => word !== CONFIRM);
    const config = await this.settings(occurrenceId, scope);
    const view = this.viewOf(scope.sessionId);
    let notice = "";
    if (verb !== "") {
      if (!(ACTIONS as readonly string[]).includes(verb) || !config.enabled)
        throw new Error(config.enabled ? USAGE : OFF);
      const name = rest.join(" ");
      if (verb === "create" ? name === "" : rest.length > 0) throw new Error(USAGE);
      await this.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          tool: "migrations.apply",
          input: {
            action: verb as Action,
            ...(verb === "create" ? { name } : {}),
            ...(confirm ? { confirmProduction: true } : {}),
          },
        },
        HANDOFF_MS,
      );
      notice = `Migration ${verb} started: approve it when asked, and its result lands in the conversation.`;
    } else view.offset = null;
    if (!config.enabled) throw new Error(OFF);
    await this.show_panel(occurrenceId, scope, config, notice);
    return { status: notice === "" ? "shown" : "started" };
  }

  /** A choice, a typed name or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const view = this.viewOf(scope.sessionId);
    let notice = "";
    let force = false;
    if (value.kind === "choice" && nodeId === "select") view.selected = value.optionId;
    else if (value.kind === "input" && nodeId === "name")
      view.name = value.text.slice(0, NAME_BYTES);
    else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "next" || nodeId === "prev") {
      const scan = await this.scanner.scan(config);
      const from = view.offset ?? Math.max(0, scan.migrations.length - config.rowsShown);
      view.offset = Math.max(0, from + (nodeId === "next" ? 1 : -1) * config.rowsShown);
    } else if (nodeId.startsWith("client:"))
      notice =
        "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
    else notice = "That action is no longer available.";
    await this.show_panel(occurrenceId, scope, config, notice, force);
    return { status: notice.slice(0, 256) };
  }
}
