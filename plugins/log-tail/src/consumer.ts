import { statSync } from "node:fs";
import { resolve } from "node:path";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { TAGS, type Configuration, type Tag } from "./config.ts";
import { commandEnv } from "./follow.ts";
import type { Host } from "./host.ts";
import { matcher, NO_FILTER, type Filter } from "./lines.ts";
import { panelChildren, tagOf, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { readTail, type ReadAsk } from "./reader.ts";
import { refusal, Refusal } from "./result.ts";
import type { Line, Tail, Tails } from "./tails.ts";

export const IDLE = "Use /tail <file ...> or /tail <command> to follow logs live.";
const USAGE =
  "Use /tail <file ...>, /tail <command>, /tail filter <text>, /tail regex <pattern>, /tail pause, /tail resume or /tail stop";

/** What a session's panel shows; it outlives the tails it looks at. */
interface Session {
  tail: string | undefined;
  /** Undefined until the person toggles one: the settings' levels apply. */
  levels: Set<Tag> | undefined;
  filter: Filter;
  pausedAt: number | undefined;
  marksOnly: boolean;
  selected: number | undefined;
  notice: string;
}

/** What `/tail` was asked to follow. */
type Plan = { files: string[] } | { command: string };

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** A line of words is files when each exists, else a command; a lone path that does not exist is a mistake, not a command. */
function plan(said: string, workspace: string, config: Configuration): Plan {
  const whole = resolve(workspace, said);
  if (isFile(whole)) return { files: [whole] };
  const words = said.split(/\s+/u);
  const paths = words.map((word) => resolve(workspace, word));
  if (paths.every(isFile)) return { files: paths };
  if (words.length === 1 && /[\\/]|\.\w{1,5}$/u.test(said))
    throw new Refusal(`${said} is not a file in the workspace.`);
  if (!config.allowCommands)
    throw new Refusal(
      "Following a command is turned off: set allowCommands in the plugin settings.",
    );
  return { command: said };
}

/** The tools, the /tail command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: Host,
    private readonly workspace: string,
    readonly tails: Tails,
    private readonly publisher: Publisher,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        tail: undefined,
        levels: undefined,
        filter: NO_FILTER,
        pausedAt: undefined,
        marksOnly: false,
        selected: undefined,
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (tool !== "tail.read") throw new Error("Unknown handler");
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (!config.enabled) throw new Refusal("The log-tail plugin is turned off in its settings.");
      return (await readTail(
        config,
        (input ?? {}) as ReadAsk,
        this.tails,
        this.workspace,
      )) as never;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refusal(error.message) as never;
    }
  }

  /** The tail a session looks at: the one it chose, else the newest. */
  private current(session: Session): Tail | undefined {
    return (session.tail ? this.tails.get(session.tail) : undefined) ?? this.tails.list().at(-1);
  }

  private view(config: Configuration, session: Session): View {
    const tail = this.current(session);
    const levels = session.levels ?? new Set<Tag>(config.levels);
    const base = {
      notice: config.enabled
        ? session.notice
        : "The log-tail plugin is turned off in its settings.",
      tails: this.tails.list(),
      tail,
      levels,
      filter: session.filter,
      pausedAt: session.pausedAt,
      marksOnly: session.marksOnly,
      selected: session.selected,
    };
    if (!tail || !config.enabled)
      return { ...base, tail: config.enabled ? tail : undefined, rows: [], matched: 0, counts: {} };
    const until = session.pausedAt ?? Infinity;
    const pool: readonly Line[] = session.marksOnly
      ? [...tail.marks.values()].toSorted((a, b) => a.n - b.n)
      : tail.lines.filter((line) => line.n <= until);
    const counts: Partial<Record<Tag, number>> = {};
    for (const line of pool) counts[tagOf(line)] = (counts[tagOf(line)] ?? 0) + 1;
    const test = matcher(session.filter);
    const matching = pool.filter((line) => levels.has(tagOf(line)) && test(line.text));
    return { ...base, rows: matching.slice(-config.panelRows), matched: matching.length, counts };
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const view = this.view(config, this.session(scope));
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config, this.publisher.drawn),
      view.notice === "" ? IDLE : view.notice,
    );
  }

  /** Follows what was named, or finds the tail that already does. */
  private async start(occurrenceId: string, config: Configuration, session: Session, said: string) {
    const what = plan(said, this.workspace, config);
    const key = "files" in what ? what.files.join("\n") : what.command;
    const known = this.tails.list().find((tail) => !tail.ended && tail.key === key);
    if (known) {
      Object.assign(session, { tail: known.id, pausedAt: undefined, selected: undefined });
      session.notice = `Already following ${known.label} as ${known.id}.`;
      return;
    }
    if (this.tails.running() >= config.maxFollowing)
      throw new Refusal(`${config.maxFollowing} tails are already running. Stop one first.`);
    const started =
      "files" in what
        ? await this.tails.startFiles(what.files, config)
        : this.tails.startCommand(what.command, this.workspace, commandEnv(), config);
    if (config.hostJobs)
      try {
        await this.host.effect(occurrenceId, started.effect);
      } catch {
        this.tails.drop(started.tail.id);
        throw new Refusal("The host did not accept the tail as a job, so it was not started.");
      }
    this.tails.confirm(started.tail.id);
    Object.assign(session, {
      tail: started.tail.id,
      pausedAt: undefined,
      selected: undefined,
      marksOnly: false,
    });
    session.notice = `Following ${started.tail.label} as ${started.tail.id}.`;
  }

  /** `/tail [file ... | command | filter … | regex … | pause | resume | stop]`. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 400)
    )
      throw new Error(USAGE);
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const word = said.split(/\s+/u)[0] ?? "";
    const rest = said.slice(word.length).trim();
    try {
      if (!config.enabled) throw new Refusal("The log-tail plugin is turned off in its settings.");
      const tail = this.current(session);
      if (word === "filter" || word === "regex") {
        const filter = { text: rest, regex: word === "regex" };
        matcher(filter);
        Object.assign(session, { filter, selected: undefined });
      } else if (word === "pause" || word === "resume") {
        if (!tail) throw new Refusal("Nothing is followed yet.");
        session.pausedAt = word === "pause" ? tail.seq : undefined;
      } else if (word === "stop") {
        const target = rest === "" ? tail : this.tails.find(rest);
        if (!target || !this.tails.stop(target.id))
          throw new Refusal(target ? `${target.id} has already ended.` : "No such tail.");
        session.notice = `Stopped ${target.label}.`;
      } else if (said !== "") await this.start(occurrenceId, config, session, said);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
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
    const tail = this.current(session);
    try {
      if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
      else if (verb === "client" || verb === "payload")
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else if (verb === "refresh") session.selected = undefined;
      else if (verb === "tail" && this.tails.get(rest))
        Object.assign(session, {
          tail: rest,
          pausedAt: undefined,
          selected: undefined,
          marksOnly: false,
        });
      else if (verb === "level" && (TAGS as readonly string[]).includes(rest)) {
        const levels = new Set(session.levels ?? config.levels);
        if (!levels.delete(rest as Tag)) levels.add(rest as Tag);
        session.levels = levels;
      } else if (verb === "preset" && config.filters[Number(rest)]) {
        const preset = config.filters[Number(rest)];
        session.filter = { text: preset?.pattern ?? "", regex: preset?.regex ?? false };
      } else if (nodeId === "filter:clear") session.filter = NO_FILTER;
      else if (nodeId === "pause" && tail) session.pausedAt = tail.seq;
      else if (nodeId === "resume") session.pausedAt = undefined;
      else if (nodeId === "marks:toggle")
        Object.assign(session, { marksOnly: !session.marksOnly, selected: undefined });
      else if (nodeId === "stop" && tail) this.tails.stop(tail.id);
      else if (verb === "pick") session.selected = Number(rest);
      else if (verb === "mark" && tail) this.toggleMark(tail, Number(rest), config);
      else session.notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }

  private toggleMark(tail: Tail, n: number, config: Configuration): void {
    if (tail.marks.delete(n)) return;
    const line = tail.find(n);
    if (!line) throw new Refusal("That line is no longer kept.");
    if (tail.marks.size >= config.bookmarkLimit)
      throw new Refusal(`${config.bookmarkLimit} bookmarks are kept; remove one first.`);
    tail.marks.set(n, line);
  }
}
