import { randomUUID } from "node:crypto";
import type { Entry } from "./analyze.ts";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { CHARTS, type Chart, type Configuration } from "./config.ts";
import type { Metrics } from "./consumer.ts";
import { IDLE, VIEW } from "./declarations.ts";
import { LANGUAGE_IDS } from "./languages.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { newView, panelChildren, type Shown, type View as State } from "./panel.ts";
import { defaultFile, find, hotspots, only } from "./rank.ts";
import { series } from "./series.ts";

/** The host frame is 64 KiB; a panel past this much is cut before it is sent. */
const FRAME_BUDGET = 52_000;
const USAGE = "Use /metrics [file] [lang:<id>] [<days>]";

/** The `/metrics` panel: sizes, a chart, hotspots, languages, and one file's functions by complexity. */
export class View {
  private readonly revisions = new Map<string, string>();
  private readonly states = new Map<string, State>();

  constructor(
    private readonly metrics: Metrics,
    private readonly registration: { registrationId: string; revision: string },
    private readonly drawn: Drawn,
  ) {}

  private state(session: string): State {
    let state = this.states.get(session);
    if (!state) {
      state = newView();
      this.states.set(session, state);
    }
    return state;
  }

  /** Reads what the panel shows; a problem with the typed file comes back as the notice. */
  private read(config: Configuration, view: State): { shown?: Shown; notice: string } {
    if (!config.enabled) return { notice: "Code metrics are turned off in their settings." };
    const days = view.days ?? config.churnDays;
    const all = this.metrics.report(config, days);
    const report = only(all, view.language);
    let notice = "";
    let selected: Entry | undefined;
    if (view.file !== "") {
      const found = find(report, view.file);
      selected = found.entry;
      if (selected === undefined)
        notice = `${view.file} is not measured.${
          found.candidates.length > 0 ? ` Did you mean: ${found.candidates.join(", ")}?` : ""
        }`;
    }
    selected ??= defaultFile(report);
    const chart = view.chart ?? config.chart;
    const bars = series(chart, report, config);
    const picture =
      config.image && this.drawn.image && bars.length > 0
        ? this.metrics.picture(bars, config)
        : undefined;
    return { shown: { all, report, selected, days, chart, bars, picture }, notice };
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
      shown: read.shown,
    });
    if (Buffer.byteLength(JSON.stringify(children)) > FRAME_BUDGET)
      children.splice(
        0,
        children.length,
        {
          kind: "text",
          nodeId: "notice",
          text: "The panel is too large to show: lower the row settings.",
        },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      );
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.metrics.host.effect(occurrenceId, {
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
            pluginId: this.metrics.host.instance.package.id,
            pluginGeneration: this.metrics.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: message === "" ? IDLE : message.slice(0, 1024) },
          root: { kind: "group", nodeId: "metrics", label: "Code metrics", children },
        },
      },
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** `/metrics [file] [lang:<id>] [<days>]` sets what the panel shows and shows it. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.metrics.host.instance.profileId)
      throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 512)
    )
      throw new Error(USAGE);
    const config = await this.metrics.host.settings(occurrenceId, scope);
    const words = (typeof argument === "string" ? argument.trim() : "")
      .split(/\s+/u)
      .filter(Boolean);
    const view = this.state(scope.sessionId);
    if (config.enabled)
      for (const word of words)
        if (/^\d+$/u.test(word)) {
          const days = Number(word);
          if (days < 1 || days > 3650)
            throw new Error("The window is a number of days from 1 to 3650");
          view.days = days;
        } else if (word.startsWith("lang:")) {
          const id = word.slice(5);
          if (id !== "all" && !LANGUAGE_IDS.includes(id))
            throw new Error(`Languages: all, ${LANGUAGE_IDS.join(", ")}`);
          view.language = id === "all" ? undefined : id;
        } else view.file = word;
    await this.publish(occurrenceId, scope, config, "");
    return { status: "shown" };
  }

  /** A typed file, a choice or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.metrics.host.instance.profileId)
      throw new Error("Profile mismatch");
    const config = await this.metrics.host.settings(occurrenceId, scope);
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
    if (value.kind === "choice") {
      if (nodeId === "chart" && CHARTS.includes(value.optionId as Chart))
        view.chart = value.optionId as Chart;
      else if (
        nodeId === "language" &&
        (value.optionId === "all" || LANGUAGE_IDS.includes(value.optionId))
      )
        view.language = value.optionId === "all" ? undefined : value.optionId;
      else if (nodeId === "days" && Number(value.optionId) >= 1) view.days = Number(value.optionId);
      else if (nodeId === "pick") {
        const report = only(
          this.metrics.report(config, view.days ?? config.churnDays),
          view.language,
        );
        const row = hotspots(report)[Number(value.optionId.replace(/^p/u, ""))];
        if (row) view.file = row.path;
      } else return "That action is no longer available.";
      return "";
    }
    if (value.kind === "input") {
      if (nodeId !== "file") return "That action is no longer available.";
      view.file = value.text.trim();
      return "";
    }
    return nodeId === "refresh" ? "" : "That action is no longer available.";
  }
}
