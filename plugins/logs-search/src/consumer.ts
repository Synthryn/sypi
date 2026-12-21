import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { cliEnv, Refusal } from "./cli.ts";
import { LEVELS, type Configuration, type LevelChoice } from "./config.ts";
import { json, type Ask, type Engine } from "./engine.ts";
import type { Follows } from "./follow.ts";
import type { Host } from "./host.ts";
import { panelChildren, type Row, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { around, blank, refusal, where, type Result } from "./result.ts";
import type { Found } from "./search.ts";

export const IDLE =
  "Use /logs to look for errors in your log sources and ask the agent about them.";

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  source: string | undefined;
  level: LevelChoice | undefined;
  grouped: boolean | undefined;
  query: string;
  selected: number | undefined;
  notice: string;
}

function rowsOf(found: Found, grouped: boolean): Row[] {
  if (grouped)
    return found.groups.map((group) => ({
      level: group.level,
      count: group.count,
      first: group.earliest.time,
      last: group.last.time,
      message: group.example.entry.message,
      source: where(group.labels),
      context: around(group.example),
    }));
  return found.hits
    .map((hit) => ({
      level: hit.entry.level,
      count: 1,
      first: hit.entry.time,
      last: hit.entry.time,
      message: hit.entry.message,
      source: hit.label,
      context: around(hit),
    }))
    .toReversed();
}

/** The tools, the /logs command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: Host,
    private readonly engine: Engine,
    readonly follows: Follows,
    private readonly publisher: Publisher,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        source: undefined,
        level: undefined,
        grouped: undefined,
        query: "",
        selected: undefined,
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** A tail: a program registered with the host's Jobs tray; the call returns its first lines and the job id. */
  private async followed(occurrenceId: string, config: Configuration, ask: Ask): Promise<Result> {
    if (!config.hostJobs)
      throw new Refusal("A tail shows in the Jobs tray: turn hostJobs on in the plugin settings.");
    if (this.follows.running() >= config.maxFollowing)
      throw new Refusal(
        `${config.maxFollowing} tails are already running. Stop one in the Jobs tray first.`,
      );
    const { argv, shown, source, filter } = await this.engine.tail(config, ask);
    const { id, effect } = this.follows.start(
      argv,
      cliEnv(config),
      this.engine.workspace,
      `logs ${source.name}: ${shown}`,
      config.followSeconds,
      filter,
    );
    try {
      await this.host.effect(occurrenceId, effect);
    } catch {
      this.follows.drop(id);
      throw new Refusal("The host did not accept the tail as a job, so it was not started.");
    }
    this.follows.confirm(id);
    const first = await this.follows.preview(id, config.followPreviewSeconds * 1000);
    const lines = first.text.trimEnd() === "" ? 0 : first.text.trimEnd().split("\n").length;
    return blank({
      type: "tail",
      source: source.name,
      status: first.ended ? "ok" : "following",
      job: id,
      text: first.text,
      matches: lines,
      summary: first.ended
        ? `The tail ended after ${lines} lines.`
        : `Tailing ${source.name} in the Jobs tray as ${id} (stop it there; it ends after ${config.followSeconds} s). ${lines} lines so far.`,
    });
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const ask = (input ?? {}) as Ask;
    try {
      if (tool === "logs.search")
        return json((await this.engine.search(config, ask, remainingMs, signal)).result);
      if (tool === "logs.tail") return json(await this.followed(occurrenceId, config, ask));
      if (tool === "logs.sources") return json(await this.engine.list(config));
      throw new Error("Unknown handler");
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return json(refusal(error.message));
    }
  }

  private async view(config: Configuration, session: Session, signal?: AbortSignal): Promise<View> {
    const empty: View = {
      notice: session.notice,
      sources: config.sources.map((source) => source.name),
      source: "",
      level: "any",
      grouped: true,
      query: session.query,
      rows: [],
      matched: 0,
      scanned: 0,
      levels: {},
      selected: undefined,
    };
    if (!config.enabled)
      return {
        ...empty,
        sources: [],
        notice: "The logs-search plugin is turned off in its settings.",
      };
    if (empty.sources.length === 0)
      return {
        ...empty,
        notice: "No log sources are configured. Add one under `sources` in the plugin settings.",
      };
    const ask: Ask = {
      ...(session.source === undefined ? {} : { source: session.source }),
      ...(session.query === "" ? {} : { query: session.query }),
      ...(session.level === undefined ? {} : { level: session.level }),
      group: session.grouped ?? config.groupRepeats,
      limit: config.panelRows,
    };
    try {
      const done = await this.engine.search(config, ask, undefined, signal);
      const grouped = ask.group === true;
      const notes = done.result.summary.includes("No matches") ? done.result.text : "";
      return {
        ...empty,
        notice: [session.notice, notes].filter(Boolean).join("\n"),
        source: session.source ?? done.sources[0] ?? "",
        level: this.engine.level(config, ask),
        grouped,
        rows: rowsOf(done.found, grouped),
        matched: done.found.matched,
        scanned: done.found.scanned,
        levels: done.found.levels,
        selected: session.selected,
      };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...empty, notice: error.message };
    }
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const view = await this.view(config, session);
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config, this.publisher.drawn),
      view.notice === "" ? IDLE : view.notice,
    );
  }

  /** `/logs [source] [text]`: shows the panel for that source, searching for the text when there is one. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 200)
    )
      throw new Error("Use /logs [source] [text to find]");
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const [word = "", ...rest] = said.split(/\s+/u);
    const named = word === "all" || config.sources.some((source) => source.name === word);
    Object.assign(session, {
      notice: "",
      selected: undefined,
      source: named ? word : session.source,
      query: named ? rest.join(" ") : said,
      level: undefined,
    });
    await this.show(occurrenceId, scope, config);
    return { status: "shown" };
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    try {
      if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
      else if (verb === "refresh") session.selected = undefined;
      else if (
        verb === "source" &&
        (rest === "all" || config.sources.some((source) => source.name === rest))
      )
        Object.assign(session, { source: rest, selected: undefined });
      else if (verb === "level" && (LEVELS as readonly string[]).includes(rest))
        Object.assign(session, { level: rest, selected: undefined });
      else if (nodeId === "toggle:group")
        Object.assign(session, {
          grouped: !(session.grouped ?? config.groupRepeats),
          selected: undefined,
        });
      else if (verb === "pick") session.selected = Number(rest);
      else if (nodeId === "tail") {
        const result = await this.followed(occurrenceId, config, {
          ...(session.source === undefined || session.source === "all"
            ? {}
            : { source: session.source }),
          ...(session.query === "" ? {} : { query: session.query }),
          ...(session.level === undefined ? {} : { level: session.level }),
        });
        session.notice = result.summary;
      } else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else session.notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
