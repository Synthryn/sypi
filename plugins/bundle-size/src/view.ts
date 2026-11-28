import { randomUUID } from "node:crypto";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { bytesText } from "./analysis.ts";
import type { Configuration } from "./config.ts";
import { Refusal, type Bundles } from "./consumer.ts";
import { IDLE, VIEW } from "./declarations.ts";
import { interactionsOf, panelChildren, type Drawn, type View as State } from "./panel.ts";
import type { Analysis } from "./report.ts";

/** The host frame is 64 KiB; a panel past this much is cut before it is sent. */
const FRAME_BUDGET = 52_000;
const USAGE =
  "Use /bundle [stats file or build folder], /bundle baseline or /bundle baseline clear";
const OFF = "The bundle report is turned off in its settings.";

/** The `/bundle` panel: sizes, a treemap, the largest modules, duplicates, budgets and the baseline. */
export class View {
  private readonly revisions = new Map<string, string>();
  private readonly states = new Map<string, State>();

  constructor(
    private readonly bundles: Bundles,
    private readonly registration: { registrationId: string; revision: string },
    private readonly drawn: Drawn,
  ) {}

  private state(session: string): State {
    let state = this.states.get(session);
    if (!state) {
      state = { source: "" };
      this.states.set(session, state);
    }
    return state;
  }

  /** Reads what the panel shows; a build that cannot be read comes back as the notice. */
  private read(
    config: Configuration,
    view: State,
  ): { analysis?: Analysis; picture?: string; notice: string } {
    if (!config.enabled) return { notice: OFF };
    try {
      const analysis = this.bundles.analyse(config, view.source);
      const picture =
        config.image && this.drawn.image ? this.bundles.picture(analysis, config) : undefined;
      return { analysis, ...(picture === undefined ? {} : { picture }), notice: "" };
    } catch (error) {
      if (error instanceof Refusal) return { notice: error.message };
      throw error;
    }
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const view = this.state(scope.sessionId);
    const read = this.read(config, view);
    const message = [notice, read.notice].filter((part) => part !== "").join(" ");
    const children = panelChildren({
      view,
      config,
      drawn: this.drawn,
      notice: message,
      analysis: read.analysis,
      picture: read.picture,
    });
    if (Buffer.byteLength(JSON.stringify(children)) > FRAME_BUDGET)
      children.splice(
        0,
        children.length,
        {
          kind: "text",
          nodeId: "notice",
          text: "The panel is too large to show: lower the table rows in the settings.",
        },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      );
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.bundles.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.registration.revision,
      delivery: {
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
            pluginId: this.bundles.host.instance.package.id,
            pluginGeneration: this.bundles.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: message === "" ? IDLE : message.slice(0, 1024) },
          root: { kind: "group", nodeId: "bundle", label: "Bundle size", children },
        },
      },
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Keeps the build as the baseline; the notice says what was kept. */
  private save(config: Configuration, view: State): string {
    try {
      const bundle = this.bundles.sources.load(config, view.source);
      this.bundles.baselines.save(bundle, Date.now());
      return `Baseline saved: ${bytesText(bundle.total, config.units)} from ${bundle.source}.`;
    } catch (error) {
      if (error instanceof Refusal) return error.message;
      throw error;
    }
  }

  private clear(): string {
    return this.bundles.baselines.clear() ? "Baseline cleared." : "There was no baseline.";
  }

  /** `/bundle [source]`, `/bundle baseline`, `/bundle baseline clear`: sets what the panel reads and shows it. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.bundles.host.instance.profileId)
      throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 512)
    )
      throw new Error(USAGE);
    const config = await this.bundles.host.settings(occurrenceId, scope);
    const words = (typeof argument === "string" ? argument.trim() : "")
      .split(/\s+/u)
      .filter(Boolean);
    const view = this.state(scope.sessionId);
    let notice = "";
    if (config.enabled) {
      if (words[0] === "baseline" && words.length <= 2) {
        if (words[1] !== undefined && words[1] !== "clear") throw new Error(USAGE);
        notice = words[1] === "clear" ? this.clear() : this.save(config, view);
      } else if (words.length > 0) view.source = words.join(" ");
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: "shown" };
  }

  /** A typed source or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.bundles.host.instance.profileId)
      throw new Error("Profile mismatch");
    const config = await this.bundles.host.settings(occurrenceId, scope);
    const view = this.state(scope.sessionId);
    const notice = config.enabled ? this.apply(config, view, nodeId, value) : "";
    await this.publish(occurrenceId, scope, config, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }

  /** Changes the panel's state for one action; the returned text is the notice. */
  private apply(
    config: Configuration,
    view: State,
    nodeId: string,
    value: PluginHostMethodMap["plugin.view.action"]["params"]["value"],
  ): string {
    if (value.kind === "input") {
      if (nodeId !== "source") return "That action is no longer available.";
      view.source = value.text.trim();
      return "";
    }
    if (nodeId === "refresh") return "";
    if (nodeId === "baseline-save") return this.save(config, view);
    if (nodeId === "baseline-clear") return this.clear();
    return "That action is no longer available.";
  }
}
