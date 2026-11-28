import { join } from "node:path";
import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { clip, type Drawn } from "../../openapi/src/nodes.ts";
import { Refusal } from "../../openapi/src/spec.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import type { Notify } from "./host-jobs.ts";
import { line, requestText, responseText } from "./log.ts";
import { OverrideFile } from "./overrides.ts";
import { panelChildren } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { MockServer } from "./server.ts";
import { loadSpec } from "./specs.ts";

export const USAGE = "Usage: /mock [start [spec file] | stop | restart | clear]";
const SPEC_PATH = /\.(json|ya?ml)$/iu;

interface Session {
  notice: string;
  selected: number | undefined;
}

interface Ask {
  spec?: string;
  port?: number;
  id?: number;
  path?: string;
  method?: string;
  limit?: number;
}

/** The result of a tool call: a refusal is a result, because a failed call reaches the model only as "denied". */
interface Result {
  readonly status: "ok" | "refused";
  readonly text: string;
  readonly url: string;
  readonly running: boolean;
  readonly routes: number;
  readonly requests: number;
}

/** The mock server, its panel, `/mock` and the three tools. */
export class Consumer {
  readonly server = new MockServer();
  private serial = 0;
  private jobId: string | undefined;
  private notify: Notify | undefined;
  private file: OverrideFile | undefined;
  private readonly sessions = new Map<string, Session>();
  /** Sessions whose person opened /mock: tool calls refresh their panel. */
  private readonly opened = new Set<string>();

  constructor(
    private readonly host: Host,
    private readonly workspace: string,
    private readonly publisher: Publisher,
    private readonly drawn: Drawn,
  ) {}

  attachHost(notify: Notify): void {
    this.notify = notify;
  }

  /** The person stopped the server in the host's Jobs tray. */
  stopFromHost(jobId: string): void {
    if (jobId === this.jobId) void this.server.stop("cancelled");
  }

  /** The plugin process is ending: the server goes with it. */
  stopAll(): void {
    void this.server.stop("cancelled");
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { notice: "", selected: undefined };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private result(status: Result["status"], text: string): PluginHostJson {
    const { server } = this;
    return {
      status,
      text: clip(text, 23000),
      url: server.url ?? "",
      running: server.running,
      routes: server.routeCount,
      requests: server.log.length,
    };
  }

  /** Starts the server unless it runs; says what it serves. */
  private async start(
    occurrenceId: string,
    config: Configuration,
    wanted: string | undefined,
    port: number | undefined,
  ): Promise<string> {
    if (this.server.running) return `The mock server is already running at ${this.server.url}.`;
    const spec = await loadSpec(this.workspace, config, wanted);
    const jobId = `mock-${++this.serial}`;
    const feed =
      this.notify && config.hostJobs
        ? await this.host.job(occurrenceId, jobId, `mock API: ${spec.name}`, this.notify)
        : undefined;
    this.jobId = jobId;
    this.file = new OverrideFile(join(this.workspace, config.overridesFile), this.workspace);
    try {
      await this.server.start({
        spec,
        config: port === undefined ? config : { ...config, port },
        overrides: this.file,
        hooks: {
          output: (text) => feed?.output(text),
          end: (status, code) => feed?.end(status, code),
        },
      });
    } catch (error) {
      feed?.end("failed", 1);
      throw error;
    }
    return `Mock API for ${spec.name} (${spec.title}) running at ${this.server.url}: ${this.server.routeCount} routes.`;
  }

  private async stop(): Promise<string> {
    if (!this.server.running) return "The mock server is not running.";
    await this.server.stop();
    return "Stopped.";
  }

  /** A tool call. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    if (this.server.running) this.server.config = config;
    try {
      if (!config.enabled) throw new Refusal("The API mock is turned off in its settings.");
      if (!config.modelTool)
        throw new Refusal(
          "The model may not use the API mock: modelTool is off in the plugin settings.",
        );
      const ask = (input ?? {}) as Ask;
      let said: string;
      if (tool === "mock.start") said = await this.start(occurrenceId, config, ask.spec, ask.port);
      else if (tool === "mock.stop") said = await this.stop();
      else if (tool === "mock.requests") said = this.requests(ask, config);
      else throw new Error("Unknown handler");
      if (tool !== "mock.requests" && this.opened.has(scope.sessionId))
        await this.show(occurrenceId, scope, config).catch(() => undefined);
      return this.result("ok", tool === "mock.start" ? `${said}\n${this.routeList()}` : said);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return this.result("refused", error.message);
    }
  }

  /** What the model needs to call the API: method and full path of every route. */
  private routeList(): string {
    const spec = this.server.spec;
    if (!this.server.running || !spec) return "";
    const base = this.server.url ?? "";
    const rows = spec.operations
      .slice(0, 60)
      .map((op) => `${op.method} ${base}${this.server.prefix}${op.path}`);
    return `${rows.join("\n")}${spec.operations.length > rows.length ? `\n… ${spec.operations.length - rows.length} more` : ""}`;
  }

  private requests(ask: Ask, config: Configuration): string {
    const { log } = this.server;
    if (ask.id !== undefined) {
      const entry = log.find((item) => item.id === ask.id);
      if (!entry) throw new Refusal(`No request #${ask.id} in the log (${log.length} kept).`);
      return [
        line(entry),
        entry.route === "" ? "No route matched." : `Route: ${entry.route}`,
        requestText(entry, config.bodyChars),
        responseText(entry, config.bodyChars),
      ].join("\n\n");
    }
    const found = log
      .filter(
        (entry) =>
          (ask.path === undefined || entry.path.includes(ask.path)) &&
          (ask.method === undefined || entry.method === ask.method),
      )
      .toReversed();
    const shown = found.slice(0, ask.limit ?? 20);
    if (shown.length === 0)
      return this.server.running
        ? "No matching requests yet."
        : "The mock server has served nothing.";
    return [`${found.length} requests, newest first:`, ...shown.map(line)].join("\n");
  }

  /** The panel for a session, drawn from the server's state. */
  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const { server } = this;
    const overrides = this.file;
    const found = overrides?.current() ?? {};
    const children = panelChildren(
      {
        config,
        running: server.running,
        url: server.url,
        spec: server.spec?.name ?? "",
        routes: server.routeCount,
        notice: session.notice,
        log: server.log,
        selected: session.selected,
        overrides: {
          file: config.overridesFile,
          count: Object.keys(found).length,
          error: overrides?.error ?? "",
        },
      },
      this.drawn,
    );
    await this.publisher.panel(
      occurrenceId,
      scope,
      children,
      session.notice ||
        (server.url
          ? `Mock API at ${server.url}, ${server.log.length} requests`
          : "Mock API stopped"),
    );
  }

  private async guard(work: () => Promise<string>): Promise<string> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return error.message;
    }
  }

  private async run(occurrenceId: string, config: Configuration, text: string): Promise<string> {
    const [verb = "", ...rest] = text.trim().split(/\s+/u);
    const file = rest.join(" ");
    if (verb === "" && rest.length === 0) return "";
    if (SPEC_PATH.test(verb) && rest.length === 0)
      return this.start(occurrenceId, config, verb, undefined);
    switch (verb) {
      case "start":
        return this.start(occurrenceId, config, file === "" ? undefined : file, undefined);
      case "stop":
        return this.stop();
      case "restart":
        await this.server.stop();
        return this.start(occurrenceId, config, file === "" ? undefined : file, undefined);
      case "clear":
        this.server.clear();
        return "Log cleared.";
      default:
        throw new Refusal(USAGE);
    }
  }

  /** `/mock` and its words; the notice says how it went. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: unknown,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 600)
    )
      throw new Error(USAGE);
    const config = await this.host.settings(occurrenceId, scope);
    this.opened.add(scope.sessionId);
    const session = this.session(scope);
    if (this.server.running) this.server.config = config;
    session.notice = await this.guard(async () => {
      if (!config.enabled) throw new Refusal("The API mock is turned off in its settings.");
      return this.run(occurrenceId, config, typeof argument === "string" ? argument : "");
    });
    await this.show(occurrenceId, scope, config);
    return { status: "shown" };
  }

  /** A press or a chosen request in the panel. */
  async action(
    params: PluginHostMethodMap["plugin.view.action"]["params"],
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    this.opened.add(scope.sessionId);
    const session = this.session(scope);
    if (this.server.running) this.server.config = config;
    session.notice = await this.guard(async () => {
      if (value.kind === "choice" && nodeId === "request") {
        session.selected = Number(value.optionId);
        return "";
      }
      if (value.kind !== "press") return "Not changed: that action is not supported.";
      if (nodeId.startsWith("client:"))
        return "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      if (nodeId === "refresh") return "";
      if (nodeId === "start" || nodeId === "stop" || nodeId === "restart" || nodeId === "clear")
        return this.run(occurrenceId, config, nodeId);
      return "That action is no longer available.";
    });
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
