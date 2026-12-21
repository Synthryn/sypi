import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { SORTS, type Configuration, type Sort } from "./config.ts";
import { IDLE } from "./declarations.ts";
import { changed, diffCoverage, type DiffCoverage } from "./diff.ts";
import { findProgram, programEnv } from "./exec.ts";
import type { Host } from "./host.ts";
import type { Jobs } from "./jobs.ts";
import { Refusal } from "./model.ts";
import { panelChildren, pickable, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import type { Coverage, Loaded } from "./report.ts";
import { refusal, reportResult, uncoveredResult, type Result } from "./result.ts";

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  path: string | undefined;
  sort: Sort | undefined;
  diff: boolean | undefined;
  selected: string | undefined;
  notice: string;
}

const json = (value: Result): PluginHostJson => toHostJson(value);

/** A tool call's arguments, checked against what the schema allows. */
function inputOf(input: PluginHostJson, allowed: readonly string[]): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  const given = input as Record<string, unknown>;
  for (const key of Object.keys(given))
    if (!allowed.includes(key)) throw new Refusal(`Unknown argument ${key}`);
  return given;
}

const text = (given: Record<string, unknown>, key: string): string | undefined => {
  const value = given[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "" || value.length > 512 || value.includes("\0"))
    throw new Refusal(`${key} must be a non-empty path of at most 512 characters`);
  return value;
};

const whole = (
  given: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined => {
  const value = given[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Refusal(`${key} must be a whole number from ${min} to ${max}`);
  return value;
};

/** The tools, the /coverage command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: Host,
    private readonly coverage: Coverage,
    readonly jobs: Jobs,
    private readonly publisher: Publisher,
    private readonly now: () => number = Date.now,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        path: undefined,
        sort: undefined,
        diff: undefined,
        selected: undefined,
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private async diffOf(config: Configuration, loaded: Loaded): Promise<DiffCoverage | string> {
    try {
      return diffCoverage(await changed(this.coverage.root, config), loaded.report.files);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return `Diff coverage unavailable: ${error.message}`;
    }
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (!config.enabled) throw new Refusal("The coverage plugin is turned off in its settings.");
      if (tool === "coverage.report") {
        const given = inputOf(input, ["path", "sort", "limit", "diff"]);
        const sort = given["sort"] ?? config.sort;
        if (typeof sort !== "string" || !(SORTS as readonly string[]).includes(sort))
          throw new Refusal(`sort must be one of ${SORTS.join(", ")}`);
        if (given["diff"] !== undefined && typeof given["diff"] !== "boolean")
          throw new Refusal("diff must be true or false");
        const loaded = this.coverage.load(config, text(given, "path"));
        const wantDiff = given["diff"] ?? config.diff;
        return json(
          reportResult(loaded, config, {
            sort: sort as Sort,
            limit: whole(given, "limit", 1, 200) ?? config.reportFiles,
            diff: wantDiff ? await this.diffOf(config, loaded) : "",
          }),
        );
      }
      if (tool === "coverage.uncovered") {
        const given = inputOf(input, ["file", "path", "context"]);
        const file = text(given, "file");
        if (file === undefined) throw new Refusal("file is required");
        const loaded = this.coverage.load(config, text(given, "path"));
        const found = this.coverage.pick(loaded, file);
        return json(
          uncoveredResult(
            loaded,
            found,
            this.coverage.source(config, found.path),
            config,
            whole(given, "context", 0, 10) ?? config.contextLines,
          ),
        );
      }
      throw new Error("Unknown handler");
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return json(refusal(error.message));
    }
  }

  /** Starts the configured command as a job in the host's Jobs tray; the returned text says how it began. */
  private async run(occurrenceId: string, config: Configuration): Promise<string> {
    const [program = "", ...rest] = config.command;
    if (program === "")
      throw new Refusal(
        "No coverage command is set: add `command` (a program and its arguments) in the plugin settings.",
      );
    if (this.jobs.running())
      throw new Refusal("The coverage command is already running; stop it in the Jobs tray first.");
    const found = findProgram(program, config, this.coverage.root);
    if (!found)
      throw new Refusal(
        `${program} was not found. Install it, or set \`path\` in the plugin settings to its folder.`,
      );
    const { id, effect } = this.jobs.start(
      [found, ...rest],
      programEnv(config, this.coverage.root),
      this.coverage.root,
      `coverage: ${config.command.join(" ")}`,
      config.timeoutSeconds,
      this.now(),
    );
    try {
      await this.host.effect(occurrenceId, effect);
    } catch {
      this.jobs.drop(id);
      throw new Refusal("The host did not accept the command as a job, so it was not started.");
    }
    this.jobs.confirm(id);
    return `Running ${config.command.join(" ")} in the Jobs tray as ${id}; press Refresh when it ends.`;
  }

  private async view(config: Configuration, session: Session): Promise<View> {
    const base = {
      sort: session.sort ?? config.sort,
      diffOn: session.diff ?? config.diff,
      canRun: config.command.length > 0,
      run: this.jobs.last,
      now: this.now(),
      selected: undefined,
      diff: undefined,
    };
    if (!config.enabled)
      return {
        ...base,
        notice: "The coverage plugin is turned off in its settings.",
        loaded: undefined,
        canRun: false,
      };
    let loaded: Loaded;
    try {
      loaded = this.coverage.load(config, session.path);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return {
        ...base,
        notice: [session.notice, error.message].filter(Boolean).join("\n"),
        loaded: undefined,
      };
    }
    const file = loaded.report.files.find((item) => item.path === session.selected);
    return {
      ...base,
      notice: session.notice,
      loaded,
      selected: file ? { file, source: this.coverage.source(config, file.path) } : undefined,
      diff: base.diffOn ? await this.diffOf(config, loaded) : undefined,
    };
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const view = await this.view(config, this.session(scope));
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config, this.publisher.drawn),
      view.notice === "" ? IDLE : view.notice,
    );
  }

  /** `/coverage [run | report <path> | <file>]`: the panel, optionally after starting the command, choosing a report or a file. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 300)
    )
      throw new Error("Use /coverage [run | report <path> | <file>]");
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    try {
      if (said === "run") session.notice = await this.run(occurrenceId, config);
      else if (said.startsWith("report ")) {
        const path = said.slice(7).trim();
        this.coverage.load(config, path);
        Object.assign(session, { path: this.coverage.find(config, path), selected: undefined });
      } else if (said !== "") {
        const loaded = this.coverage.load(config, session.path);
        session.selected = this.coverage.pick(loaded, said).path;
      }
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
    try {
      if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
      else if (nodeId === "run") session.notice = await this.run(occurrenceId, config);
      else if (verb === "sort" && (SORTS as readonly string[]).includes(rest))
        session.sort = rest as Sort;
      else if (nodeId === "diff:toggle") session.diff = !(session.diff ?? config.diff);
      else if (verb === "pick") {
        const loaded = this.coverage.load(config, session.path);
        const file = pickable(loaded, session.sort ?? config.sort, config)[Number(rest)];
        session.selected =
          file === undefined || session.selected === file.path ? undefined : file.path;
      } else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else if (nodeId !== "refresh") session.notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
