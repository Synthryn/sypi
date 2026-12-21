import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, ECOSYSTEMS, JUMPS, type Configuration } from "./config.ts";
import { HostJobs, Jobs, Refusal, type Notify } from "./jobs.ts";
import { crateRegistry, within, type Effect } from "./registry.ts";
import { Panels } from "./panels.ts";
import { ALL, FILTER_BYTES, type View } from "./panel.ts";
import { Scanner, type Scan } from "./scan.ts";
import { argumentsOf, jobResult, listResult, parse, refused, resolve } from "./tools.ts";
import { targetVersion, upgradeArgv } from "./upgrade.ts";
import { VulnSide } from "./vuln-actions.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;
/** How long a panel action waits for a scan before it draws what it has. */
const ACTION_MS = 20_000;
const HANDOFF_MS = 15_000;
/** How long a cancelled call waits for the command it stopped to end. */
const STOP_MS = 5000;
const OFF = "Dependency updates are turned off in the package settings.";
const STILL = "The checks are still running; press Rescan in a moment.";

/** The tools, the /deps command and its panel. */
export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private hostJobs: HostJobs | undefined;
  private readonly vulns: VulnSide;
  private readonly panels: Panels;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    view: { registrationId: string; revision: string },
    private readonly workspace: string,
    readonly scanner = new Scanner(workspace),
    readonly jobs = new Jobs(workspace),
    private readonly clock: () => number = Date.now,
  ) {
    this.vulns = new VulnSide(workspace);
    this.panels = new Panels(instance, view, workspace, (occurrenceId, spec) =>
      this.effect(occurrenceId, spec),
    );
    jobs.onOutput = (job, text) => this.hostJobs?.output(job.id, text);
    jobs.onEnd = (job) => {
      // The tools will say something different now.
      this.scanner.invalidate();
      this.hostJobs?.end(job);
    };
  }

  /** Lets upgrades show in the host's Jobs tray: `notify` sends the host a report on a job. */
  attachHost(notify: Notify): void {
    this.hostJobs = new HostJobs(notify);
  }

  /** The person stopped an upgrade in the host's Jobs tray. */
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

  private effectOf(occurrenceId: string): Effect {
    return (spec, remainingMs) => this.effect(occurrenceId, spec, remainingMs);
  }

  /** The scan, or undefined when it needs longer than `ms`: it keeps running and is reused. */
  private scanned(
    occurrenceId: string,
    config: Configuration,
    ms: number,
    force = false,
    signal?: AbortSignal,
  ): Promise<Scan | undefined> {
    const scan = this.scanner.scan(config, {
      force,
      registry: crateRegistry(
        (spec, remainingMs) => this.effect(occurrenceId, spec, remainingMs),
        config,
      ),
      ...(signal ? { signal } : {}),
    });
    return within(scan, ms);
  }

  /** Draws the panel again after an upgrade changed what it tells, if the person has it open. */
  private async refreshPanel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.panels.views.has(scope.sessionId)) return;
    try {
      const scan = await this.scanned(occurrenceId, config, 0);
      await this.panels.publish(occurrenceId, scope, config, scan, "");
    } catch {
      // The upgrade already ran; a stale panel must not turn its result into a failure.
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
      const budget = Math.max(0, remainingMs - MARGIN_MS);
      if (tool === "vulns_check")
        return await this.vulns.check(this.effectOf(occurrenceId), config, input, signal);
      if (tool === "deps.outdated")
        return await this.outdated(occurrenceId, config, input, budget, signal);
      return await this.upgrade(occurrenceId, scope, config, input, budget, signal);
    } catch (error) {
      if (!(error instanceof Refusal) || tool !== "deps.upgrade") throw error;
      return refused(error.message);
    }
  }

  private async outdated(
    occurrenceId: string,
    config: Configuration,
    input: PluginHostJson,
    budget: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const { query, refresh, limit } = parse.outdated(
      argumentsOf(input, ["ecosystem", "filter", "jump", "security", "refresh", "limit"]),
      config,
    );
    const scan = await this.scanned(occurrenceId, config, budget, refresh, signal);
    if (!scan)
      return {
        type: "dependencies",
        summary:
          "The checks are still running (the package managers are slow today). Call deps.outdated again in a moment; the result is kept.",
        count: 0,
        columns: ["package", "current", "wanted", "latest", "jump", "security", "changelog"],
        rows: [],
        notes: [],
        truncated: false,
      };
    return listResult(scan, query, config, this.workspace, limit);
  }

  private async upgrade(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
    budget: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const { name, to } = parse.upgrade(argumentsOf(input, ["package", "to"]));
    const scan = await this.scanned(occurrenceId, config, budget, false, signal);
    if (!scan) throw new Refusal("The checks are still running. Try again in a moment.");
    const item = resolve(scan, name);
    if (!item)
      throw new Refusal(
        `"${name}" is not outdated here. Use deps.outdated for the packages that can be upgraded.`,
      );
    const ecosystem = scan.ecosystems.find((one) => one.id === item.ecosystem);
    if (!ecosystem) throw new Refusal(`Nothing is known about ${item.ecosystem}.`);
    const target = `${item.ecosystem}:${item.name}`;
    const running = this.jobs.active(target);
    if (running) throw new Refusal(`${target} is already being upgraded (${running.id}).`);
    const choice = to === "" ? config.upgradeTo : to;
    const version = targetVersion(item, choice);
    const job = this.jobs.start(
      target,
      upgradeArgv(ecosystem, item, version, choice === "wanted"),
      config,
      scope.sessionId,
    );
    await this.show(occurrenceId, job.id, config);
    await this.jobs.wait(job.id, Math.min(config.waitSeconds * 1000, budget), signal);
    // A cancelled call stops what it started; an upgrade left running after the wait goes on in the Jobs tray.
    if (signal?.aborted && this.jobs.stop(job.id)) await this.jobs.wait(job.id, STOP_MS);
    await this.refreshPanel(occurrenceId, scope, config);
    return jobResult(job, item, version, this.clock());
  }

  /**
   * `/deps [filter]` shows the panel; `/deps upgrade <package> [latest|wanted|version]` hands the upgrade to
   * `deps.upgrade` as a run of its own: the tool's approval prompt, limits and job apply.
   */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: unknown,
    remainingMs = ACTION_MS + MARGIN_MS,
    mode: View["mode"] = "outdated",
  ) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 256)
    )
      throw new Error("Use /deps [filter] or /deps upgrade <package> [latest|wanted|version]");
    const text = typeof argument === "string" ? argument.trim() : "";
    const config = await this.settings(occurrenceId, scope);
    const view = this.panels.viewOf(scope.sessionId);
    view.mode = mode;
    if (mode === "vulns") {
      view.offset = 0;
      view.filter = text.slice(0, FILTER_BYTES);
      if (config.enabled) await this.vulns.refresh(this.effectOf(occurrenceId), config, view);
      await this.panels.publish(occurrenceId, scope, config, undefined, config.enabled ? "" : OFF);
      return { status: "shown" };
    }
    const [verb = "", ref = "", to = "", ...extra] = text.split(/\s+/u);
    let notice = "";
    if (verb.toLowerCase() === "upgrade") {
      if (!config.enabled || ref === "" || extra.length > 0)
        throw new Error(
          config.enabled ? "Use /deps upgrade <package> [latest|wanted|version]" : OFF,
        );
      await this.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          tool: "deps.upgrade",
          input: to === "" ? { package: ref } : { package: ref, to },
        },
        HANDOFF_MS,
      );
      notice = `Upgrade of ${ref} started: approve it when asked, and its result lands in the conversation.`;
    } else {
      view.filter = text.slice(0, FILTER_BYTES);
      view.offset = 0;
    }
    if (!config.enabled) await this.panels.publish(occurrenceId, scope, config, undefined, OFF);
    else {
      const scan = await this.scanned(occurrenceId, config, Math.max(0, remainingMs - MARGIN_MS));
      await this.panels.publish(occurrenceId, scope, config, scan, scan ? notice : STILL);
    }
    return { status: notice === "" ? "shown" : "started" };
  }

  /** A choice, a typed filter or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const view = this.panels.viewOf(scope.sessionId);
    let notice = "";
    let force = false;
    if (!config.enabled) notice = OFF;
    else if (nodeId === "mode:vulns" || (view.mode === "vulns" && nodeId !== "mode:outdated")) {
      notice = await this.vulns.action(this.effectOf(occurrenceId), config, view, nodeId, value);
      await this.panels.publish(occurrenceId, scope, config, undefined, notice);
      return { status: notice.slice(0, 256) };
    } else if (nodeId === "mode:outdated") {
      view.mode = "outdated";
      view.offset = 0;
    } else if (
      value.kind === "choice" &&
      nodeId === "jump" &&
      (JUMPS as readonly string[]).includes(value.optionId)
    ) {
      view.jump = value.optionId as View["jump"];
      view.offset = 0;
    } else if (value.kind === "choice" && nodeId === "ecosystem") {
      const known = (ECOSYSTEMS as readonly string[]).includes(value.optionId);
      view.ecosystem = known ? (value.optionId as View["ecosystem"]) : "";
      view.offset = 0;
    } else if (value.kind === "choice" && nodeId === "security") {
      view.security = value.optionId !== ALL;
      view.offset = 0;
    } else if (value.kind === "input" && nodeId === "filter") {
      view.filter = value.text.trim().slice(0, FILTER_BYTES);
      view.offset = 0;
    } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "next") view.offset += config.rowsShown;
    else if (nodeId === "prev") view.offset = Math.max(0, view.offset - config.rowsShown);
    else if (nodeId.startsWith("client:"))
      notice =
        "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
    else notice = "That action is no longer available.";
    const scan = config.enabled
      ? await this.scanned(occurrenceId, config, ACTION_MS, force)
      : undefined;
    await this.panels.publish(
      occurrenceId,
      scope,
      config,
      scan,
      notice === "" && !scan && config.enabled ? STILL : notice,
    );
    return { status: notice.slice(0, 256) };
  }
}
