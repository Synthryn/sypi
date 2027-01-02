import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type PluginHostMethodMap, type PluginHostScope, clip } from "@synthryn/sypi/sdk/host";
import { mixNote, rowsPicture, tokensPicture, waitPicture } from "./charts.ts";
import type { Configuration } from "./config.ts";
import { VIEW } from "./declarations.ts";
import { csv, json, type Exported } from "./exports.ts";
import { duration } from "./format.ts";
import type { Host } from "./host.ts";
import { interactionsOf, panelChildren, type Drawn, type Pictures } from "./panel.ts";
import { SPANS, summarize, type Filter, type Span, type Summary } from "./query.ts";
import { dayKey, type Store } from "./store.ts";

const IDLE = "Use /insights to see your usage: tokens, cost, speed, tools and approvals.";
const USAGE = "Use /insights [day|week|month|all] [csv|json]";
/** Chart pictures kept per chart in the data folder; the newest stay. */
const KEEP = 3;
const EXPORTS = { csv, json } as const;

type Action = PluginHostMethodMap["plugin.view.action"]["params"];
/** A session's filter, changed in place by the panel's choices. */
type State = { -readonly [K in keyof Filter]: Filter[K] };

/** The `/insights` panel: filters, summary cards, chart pictures and the exports. */
export class View {
  private readonly revisions = new Map<string, string>();
  private readonly filters = new Map<string, State>();
  private queue: Promise<unknown> = Promise.resolve();
  private serial = 0;

  constructor(
    private readonly host: Host,
    private readonly registration: { registrationId: string; revision: string },
    private readonly store: Store,
    private readonly workspace: string,
    private readonly dataDirectory: string,
    private readonly drawn: Drawn,
    private readonly now: () => number = Date.now,
  ) {}

  private filter(session: string): State {
    let found = this.filters.get(session);
    if (!found) {
      found = { span: "week", model: "", project: "" };
      this.filters.set(session, found);
    }
    return found;
  }

  /** Draws the four charts into a new folder of the plugin's data folder; the newest few folders stay. */
  private pictures(summary: Summary, config: Configuration): Pictures {
    const root = join(this.dataDirectory, "charts");
    // The host shows a picture's file name under it: one folder per render keeps the names readable.
    const directory = join(root, `${String(this.now()).padStart(15, "0")}-${++this.serial}`);
    mkdirSync(directory, { recursive: true });
    for (const old of readdirSync(root).toSorted().slice(0, -KEEP))
      rmSync(join(root, old), { recursive: true, force: true });
    const { theme, imageWidth: width } = config;
    const whole = summary.total.input + summary.total.output;
    const shares = summary.models.map(([name, req]) => ({
      label: name,
      value: req.input + req.output,
      note: mixNote(req.input + req.output, whole),
    }));
    const rest = shares.slice(config.modelsShown - 1).reduce((sum, row) => sum + row.value, 0);
    const mix =
      shares.length <= config.modelsShown
        ? shares
        : [
            ...shares.slice(0, config.modelsShown - 1),
            { label: "other", value: rest, note: mixNote(rest, whole) },
          ];
    const tools = summary.tools.slice(0, config.modelsShown);
    const draw = (name: string, png: Buffer) => {
      const path = join(directory, `${name}.png`);
      writeFileSync(path, png);
      return path;
    };
    return {
      tokens: draw("tokens-and-cost-per-day", tokensPicture(theme, width, summary.days).png),
      mix: draw(
        "model-mix",
        rowsPicture(theme, width, "Model mix", mix, "No requests in this range yet.", "output").png,
      ),
      tools: draw(
        "time-in-tools",
        rowsPicture(
          theme,
          width,
          "Time in tools",
          tools.map(([name, tool]) => ({
            label: name,
            value: tool.ms,
            note: `${tool.n} calls - ${duration(tool.ms)}`,
          })),
          "No tool calls in this range yet.",
          "cost",
        ).png,
      ),
      wait: draw("approval-wait", waitPicture(theme, width, summary.days).png),
    };
  }

  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const run = async () => {
      const filter = this.filter(scope.sessionId);
      const summary = summarize(this.store, filter, this.now(), config.utc);
      const empty = summary.total.n === 0 && summary.toolTotal.n === 0;
      const children = panelChildren({
        filter,
        summary,
        drawn: this.drawn,
        pictures: this.drawn.image && !empty ? this.pictures(summary, config) : undefined,
        modelsShown: config.modelsShown,
        notice,
      });
      const key = JSON.stringify([scope.operationId, scope.runId]);
      const result = await this.host.effect(occurrenceId, {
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
              pluginId: this.host.instance.package.id,
              pluginGeneration: this.host.instance.generation,
              viewId: VIEW,
              viewRevision: randomUUID(),
            },
            requiredInteractions: interactionsOf(children),
            fallback: { kind: "text", text: notice === "" ? IDLE : notice.slice(0, 1024) },
            root: { kind: "group", nodeId: "insights", label: "Usage insights", children },
          },
        },
      });
      const { value } = result;
      const revision =
        typeof value === "object" && value !== null && "revision" in value
          ? value["revision"]
          : undefined;
      if (typeof revision !== "string") throw new Error("Invalid presentation response");
      this.revisions.set(key, revision);
    };
    // Publications are serial: each one needs the revision the last one returned.
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Writes an export through an approved `workspace.write`; the person sees it and answers. */
  private async save(
    occurrenceId: string,
    config: Configuration,
    filter: Filter,
    format: keyof typeof EXPORTS,
  ): Promise<string> {
    const at = this.now();
    const made: Exported = EXPORTS[format](this.store, filter, at, config.utc);
    const stamp = `${dayKey(at, config.utc)}-${new Date(at).toISOString().slice(11, 19).replaceAll(":", "")}`;
    const label = `${config.exportFolder}/usage-${stamp}.${format}`;
    const result = await this.host.effect(
      occurrenceId,
      {
        kind: "workspace.write",
        path: join(this.workspace, label),
        expectedDigest: null,
        newText: made.text,
      },
      120_000,
    );
    if (result.status !== "completed")
      return `The export was ${result.status}${result.reason ? ` (${clip(result.reason, 120)})` : ""}; nothing was written.`;
    return `Saved ${label}${made.dropped > 0 ? `, without the ${made.dropped} oldest days: a write holds at most 24 KB` : ""}.`;
  }

  /** `/insights [day|week|month|all] [csv|json]` sets the period and shows the panel, or exports. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 64)
    )
      throw new Error(USAGE);
    const config = await this.host.settings(occurrenceId, scope);
    this.store.refresh();
    const words = (typeof argument === "string" ? argument.trim().toLowerCase() : "")
      .split(/\s+/u)
      .filter(Boolean);
    const filter = this.filter(scope.sessionId);
    let notice = "";
    for (const word of words) {
      if ((SPANS as readonly string[]).includes(word)) filter.span = word as Span;
      else if (word === "csv" || word === "json")
        notice = config.enabled
          ? await this.save(occurrenceId, config, filter, word)
          : "Usage insights is turned off in its settings.";
      else if (word !== "refresh") throw new Error(USAGE);
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: notice === "" ? "shown" : notice.slice(0, 256) };
  }

  /** A choice or a press in the panel. */
  async action(params: Action) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    this.store.refresh();
    const filter = this.filter(scope.sessionId);
    let notice = "";
    if (value.kind === "choice") {
      const picked = value.optionId === "all" ? "" : value.optionId.replace(/^v:/u, "");
      if (nodeId === "span" && (SPANS as readonly string[]).includes(value.optionId))
        filter.span = value.optionId as Span;
      else if (nodeId === "model") filter.model = picked;
      else if (nodeId === "project") filter.project = picked;
      else notice = "That action is no longer available.";
    } else if (value.kind === "press" && (nodeId === "export-csv" || nodeId === "export-json"))
      notice = await this.save(
        occurrenceId,
        config,
        filter,
        nodeId === "export-csv" ? "csv" : "json",
      );
    else if (value.kind !== "press" || nodeId !== "refresh")
      notice = "That action is no longer available.";
    await this.publish(occurrenceId, scope, config, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }
}
