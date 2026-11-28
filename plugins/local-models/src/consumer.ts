import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { MODEL_NAME, type Listing, type Models } from "./api.ts";
import type { Configuration } from "./config.ts";
import { Refusal } from "./host.ts";
import type { Jobs } from "./jobs.ts";
import { IDLE, PULL_BYTES, panelChildren, statusText, type View } from "./panel.ts";
import type { Running } from "./parse.ts";
import type { Publisher } from "./publish.ts";
import {
  argumentsOf,
  detailLines,
  detailResult,
  listResult,
  pullResult,
  refused,
  removeResult,
  runningResult,
} from "./tools.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;
const HANDOFF_MS = 15_000;
const USAGE =
  "Use /models-local [model], /models-local pull <model> or /models-local remove <model>";
const SERVERS = ["ollama", "openai"];

const nameOf = (value: unknown): string => {
  if (typeof value !== "string" || !MODEL_NAME.test(value.trim()))
    throw new Refusal("Give a model name such as llama3.2:3b.");
  return value.trim();
};

/** The tools, the /models-local command, its panel and the status line segment. */
export class Consumer {
  /** Sessions whose person opened /models-local, with what they chose: the panel follows the tool calls. */
  private readonly views = new Map<string, View>();

  constructor(
    private readonly models: Models,
    private readonly publisher: Publisher,
    private readonly jobs: Jobs,
  ) {}

  private get host() {
    return this.models.host;
  }

  private viewOf(session: string): View {
    const known = this.views.get(session);
    if (known) return known;
    const fresh: View = { selected: "", pull: "", detail: "" };
    this.views.set(session, fresh);
    return fresh;
  }

  /** Puts the loaded model on the status line (or hides the segment). */
  async refreshStatus(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    running?: readonly Running[],
  ) {
    let text = "";
    if (config.statusSegment && config.ollamaUrl !== "")
      try {
        text = statusText(
          config,
          running ??
            (await this.models.ps(occurrenceId, config, config.statusTimeoutSeconds * 1000)),
        );
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
      }
    await this.publisher.status(occurrenceId, scope, text);
  }

  /** The message hook: a new message is the moment the loaded model is worth looking up. */
  async hook(occurrenceId: string, scope: PluginHostScope) {
    await this.refreshStatus(occurrenceId, scope, await this.host.settings(occurrenceId, scope));
  }

  private async publishPanel(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const view = this.viewOf(scope.sessionId);
    let listing: Listing | undefined;
    let problem = IDLE;
    try {
      listing = await this.models.list(occurrenceId, config);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      problem = error.message;
    }
    view.detail = "";
    if (listing) {
      const picked = listing.models.find((model) => model.name === view.selected);
      if (!picked) view.selected = "";
      else {
        let details;
        try {
          details =
            picked.server === "ollama"
              ? await this.models.show(occurrenceId, config, picked.name)
              : undefined;
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
        }
        view.detail = detailLines(config, picked, details).slice(1).join("\n");
      }
    }
    const children = panelChildren({
      listing,
      problem,
      view,
      config,
      drawn: this.publisher.drawn,
      notice,
    });
    await this.publisher.panel(occurrenceId, scope, children, notice || problem);
    await this.refreshStatus(occurrenceId, scope, config, listing?.running);
  }

  /** Draws the panel again after a pull or removal changed what it tells, if the person has it open. */
  private async refreshPanel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.views.has(scope.sessionId)) return;
    try {
      await this.publishPanel(occurrenceId, scope, config, "");
    } catch {
      // The pull or removal already ran; a stale panel must not turn its result into a failure.
    }
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.host.instance.profileId) throw new Refusal("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const type = tool.replace(/^localmodels\./u, "");
    try {
      if (tool === "localmodels.pull")
        return (await this.pull(occurrenceId, scope, config, input, remainingMs)) as never;
      if (tool === "localmodels.remove")
        return (await this.remove(occurrenceId, scope, config, input)) as never;
      return (await this.list(occurrenceId, scope, config, input)) as never;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refused(type, error.message) as never;
    }
  }

  private async list(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
  ) {
    const args = argumentsOf(input, ["model", "running", "server", "limit"]);
    const limit = args["limit"] ?? config.tableRows;
    if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 64)
      throw new Refusal("limit must be a whole number from 1 to 64.");
    const server = args["server"] ?? "";
    if (typeof server !== "string" || (server !== "" && !SERVERS.includes(server)))
      throw new Refusal("server is ollama or openai.");
    if (args["running"] === true) {
      const running = await this.models.ps(occurrenceId, config);
      await this.refreshStatus(occurrenceId, scope, config, running);
      return runningResult(config, running);
    }
    const listing = await this.models.list(occurrenceId, config);
    await this.refreshStatus(occurrenceId, scope, config, listing.running);
    const wanted = args["model"];
    if (wanted === undefined) return listResult(config, listing, limit, server);
    const name = nameOf(wanted);
    const model =
      listing.models.find((item) => item.name === name) ??
      listing.models.find((item) => item.name === `${name}:latest`);
    if (!model)
      throw new Refusal(
        `${name} is not installed. Installed: ${listing.models.map((item) => item.name).join(", ") || "none"}.`,
      );
    const details =
      model.server === "ollama"
        ? await this.models.show(occurrenceId, config, model.name)
        : undefined;
    return detailResult(
      config,
      model,
      details,
      listing.running.find((run) => run.name === model.name),
    );
  }

  private async pull(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
    remainingMs: number,
  ) {
    const name = nameOf(argumentsOf(input, ["model"])["model"]);
    if (config.ollamaUrl === "")
      throw new Refusal("Ollama is turned off: set ollamaUrl in the package settings.");
    const { id, job } = await this.jobs.start(occurrenceId, `Pull ${name}`, config.hostJobs);
    job.append(`Pulling ${name} from ${config.ollamaUrl}\n`);
    const outcome = await this.models.pull(
      occurrenceId,
      config,
      name,
      Math.max(0, remainingMs - MARGIN_MS),
      (seconds) => job.append(`still pulling ${name} (${seconds} s)\n`),
    );
    job.append(`${outcome.message}\n`);
    job.end(outcome.status);
    await this.refreshPanel(occurrenceId, scope, config);
    return pullResult(name, outcome, id);
  }

  private async remove(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
  ) {
    const name = nameOf(argumentsOf(input, ["model"])["model"]);
    await this.models.remove(occurrenceId, config, name);
    await this.refreshPanel(occurrenceId, scope, config);
    return removeResult(name);
  }

  /** Hands a pull or removal to its tool as a run of its own: the tool's approval prompt applies. */
  private async delegate(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    model: string,
  ) {
    await this.host.effect(
      occurrenceId,
      { kind: "child.delegate", parentRunId: scope.runId, tool, input: { model } },
      HANDOFF_MS,
    );
    return `${tool === "localmodels.pull" ? "Pull" : "Removal"} of ${model} started: approve it when asked, and its result lands in the conversation.`;
  }

  /** `/models-local [model]` shows the panel; `pull <model>` and `remove <model>` hand over to the tools. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 256)
    )
      throw new Error(USAGE);
    const words = (typeof argument === "string" ? argument.trim() : "").split(/\s+/u);
    const [verb = "", ...rest] = words;
    const config = await this.host.settings(occurrenceId, scope);
    const view = this.viewOf(scope.sessionId);
    let notice = "";
    try {
      if (["pull", "remove", "rm"].includes(verb.toLowerCase())) {
        if (rest.length !== 1) throw new Refusal(USAGE);
        notice = await this.delegate(
          occurrenceId,
          scope,
          verb.toLowerCase() === "pull" ? "localmodels.pull" : "localmodels.remove",
          nameOf(rest[0]),
        );
      } else if (verb !== "") view.selected = words.join(" ");
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      notice = error.message;
    }
    await this.publishPanel(occurrenceId, scope, config, notice);
    return { status: notice === "" ? "shown" : "started" };
  }

  /** A choice or a typed name in the panel; Pull and Remove are buttons the client turns into the command. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const view = this.viewOf(scope.sessionId);
    let notice = "";
    if (value.kind === "choice" && nodeId === "model") view.selected = value.optionId;
    else if (value.kind === "input" && nodeId === "pullname")
      view.pull = value.text.trim().slice(0, PULL_BYTES);
    else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId.startsWith("client:"))
      notice =
        "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
    else if (nodeId !== "refresh") notice = "That action is no longer available.";
    await this.publishPanel(occurrenceId, scope, config, notice);
    return { status: notice.slice(0, 256) };
  }
}
