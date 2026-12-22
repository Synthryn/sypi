import { rmSync } from "node:fs";
import { basename } from "node:path";
import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "@synthryn/sypi/sdk/host";
import {
  capturedText,
  captureNote,
  pickViewport,
  toolArguments,
  toolResult,
  USAGE,
  type Budget,
  type Handoff,
  type Session,
  type ToolExtra,
} from "./choose.ts";
import { isPagePath, type Configuration, type Viewport } from "./config.ts";
import { detectServer, Refusal, serverEnv, words } from "./detect.ts";
import type { Host } from "./host.ts";
import type { Notify } from "./host-jobs.ts";
import { panelChildren, type Drawn } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { DevServer } from "./server.ts";
import { capture, detectEngine, newShotPath, pngSize, sizeKilobytes, type Shot } from "./shots.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;
const CAPTURE_MS = 30_000;

/** The dev server, its panel, `/preview` and the screenshot tool. */
export class Preview {
  readonly server = new DevServer();
  private serial = 0;
  private jobId: string | undefined;
  private notify: Notify | undefined;
  private readonly sessions = new Map<string, Session>();
  /** Sessions whose person opened /preview: tool calls refresh their panel. */
  private readonly opened = new Set<string>();
  /** The pictures the panel shows, newest first. */
  private shots: Shot[] = [];

  constructor(
    private readonly host: Host,
    private readonly workspace: string,
    private readonly directory: string,
    private readonly publisher: Publisher,
    private readonly drawn: Drawn,
  ) {}

  attachHost(notify: Notify): void {
    this.notify = notify;
  }

  /** The person stopped the server in the host's Jobs tray. */
  stopFromHost(jobId: string): void {
    if (jobId === this.jobId) void this.server.stop();
  }

  /** The plugin process is ending: the server goes with it. */
  stopAll(): void {
    this.server.killNow();
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { notice: "", page: undefined };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** Starts the server unless it runs; resolves once it listens. */
  private async startServer(occurrenceId: string, config: Configuration, budget: Budget) {
    if (this.server.phase === "ready") return;
    if (this.server.phase === "starting") throw new Refusal("The dev server is still starting.");
    const spec = detectServer(this.workspace, config);
    const jobId = `preview-${++this.serial}`;
    const feed =
      this.notify && config.hostJobs
        ? await this.host.job(occurrenceId, jobId, `dev server: ${spec.label}`, this.notify)
        : undefined;
    this.jobId = jobId;
    await this.server.start(spec.label, {
      argv: spec.argv,
      cwd: this.workspace,
      env: serverEnv(this.workspace, config),
      port: config.port > 0 ? config.port : spec.portHint,
      fixedPort: config.port > 0,
      waitMs: Math.max(1000, Math.min(config.startSeconds * 1000, budget.remainingMs - MARGIN_MS)),
      signal: budget.signal,
      hooks: {
        output: (text) => feed?.output(text),
        end: (status, code) => feed?.end(status, code),
      },
    });
  }

  /** What can take a picture: a local browser, or the browser package's tools the agent may call. */
  private async capability(occurrenceId: string, config: Configuration) {
    const engine =
      config.capture === "auto" || config.capture === "local"
        ? detectEngine(config.engine, config.pathFolders)
        : undefined;
    let tools = false;
    if (engine === undefined && (config.capture === "auto" || config.capture === "browser")) {
      const installed = await this.host.installedTools(occurrenceId);
      tools =
        installed.includes(config.browserOpenTool) && installed.includes(config.browserShotTool);
    }
    return { engine, tools };
  }

  /** One picture of a page of the running server; or, with no local browser, what the agent must call. */
  private async shoot(
    occurrenceId: string,
    config: Configuration,
    size: Viewport,
    page: string,
    budget: Budget,
  ): Promise<Shot | Handoff> {
    if (config.capture === "off")
      throw new Refusal("Screenshots are turned off (capture setting).");
    const base = this.server.url;
    if (base === undefined)
      throw new Refusal("The dev server is not running. Start it first (/preview start).");
    const { engine, tools } = await this.capability(occurrenceId, config);
    const url = `${base}${page}`;
    if (!engine) {
      if (!tools) throw new Refusal(captureNote(config, engine, tools));
      return {
        kind: "browser",
        url,
        text: `No local browser is available. Call ${config.browserOpenTool} with {"url":"${url}"} and then ${config.browserShotTool} to see the page; the browser package must be allowed to reach localhost.`,
      };
    }
    const file = newShotPath(this.directory, size.name, size.width, size.height, config.keepShots);
    await capture(engine, {
      url,
      file,
      width: size.width,
      height: size.height,
      settleMs: config.settleSeconds * 1000,
      timeoutMs: Math.min(CAPTURE_MS + config.settleSeconds * 1000, budget.remainingMs - MARGIN_MS),
      signal: budget.signal,
    });
    const found = pngSize(file);
    if (!found) throw new Refusal("The browser wrote something that is not a PNG.");
    const shot: Shot = {
      path: file,
      name: size.name,
      ...found,
      kilobytes: sizeKilobytes(file),
      url,
    };
    this.shots = [shot, ...this.shots.filter((item) => item.name !== shot.name)].slice(
      0,
      config.viewports.length,
    );
    return shot;
  }

  private discard(file: string): boolean {
    const found = this.shots.find((shot) => basename(shot.path) === file);
    if (!found) return false;
    rmSync(found.path, { force: true });
    this.shots = this.shots.filter((shot) => shot !== found);
    return true;
  }

  /** The panel for a session, drawn from the server's state and the settings. */
  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const { engine, tools } = await this.capability(occurrenceId, config);
    const page = session.page ?? config.path;
    const url = this.server.url;
    const server = this.server;
    const children = panelChildren({
      config,
      server: {
        phase: server.phase,
        label: server.label,
        url,
        exitCode: server.exitCode,
        lines: server.lines,
        errors: server.errors,
      },
      notice: session.notice,
      shots: this.shots,
      captureNote: captureNote(config, engine, tools),
      askAgent:
        url !== undefined && engine === undefined && tools
          ? `Open ${url}${page} with ${config.browserOpenTool} and take a screenshot with ${config.browserShotTool}.`
          : undefined,
      page,
      drawn: this.drawn,
    });
    await this.publisher.panel(
      occurrenceId,
      scope,
      children,
      session.notice || (url ? `Dev server running at ${url}` : `Dev server ${server.phase}`),
    );
  }

  /** The `preview.screenshot` call; a refusal is a result, because a failed call reaches the model only as "denied". */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    const result = (status: string, text: string, extra: ToolExtra = {}) =>
      toolResult(this.server, status, text, extra);
    try {
      if (!config.enabled) throw new Refusal("The web preview is turned off in its settings.");
      if (!config.modelTool)
        throw new Refusal(
          "The model may not take screenshots: modelTool is off in the plugin settings.",
        );
      const args = toolArguments(input);
      const page = args.path ?? config.path;
      const size = pickViewport(config, args.width);
      const budget = { remainingMs, signal };
      if (!this.server.running) {
        if (!config.toolStartsServer)
          throw new Refusal(
            "The dev server is not running, and the toolStartsServer setting is off: ask the person to run /preview start.",
          );
        await this.startServer(occurrenceId, config, budget);
      }
      const taken = await this.shoot(occurrenceId, config, size, page, budget);
      if (this.opened.has(scope.sessionId))
        await this.show(occurrenceId, scope, config).catch(() => undefined);
      if ("kind" in taken) return result("handoff", taken.text, { url: taken.url });
      return result("captured", capturedText(taken, config), {
        url: taken.url,
        width: taken.width,
        height: taken.height,
        paths: [taken.path],
      });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return result("refused", error.message);
    }
  }

  /** `/preview` and its words; the notice says how it went. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: unknown,
    remainingMs: number,
    signal: AbortSignal,
  ) {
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
    session.notice = await this.guard(async () => {
      if (!config.enabled) throw new Refusal("The web preview is turned off in its settings.");
      return this.run(
        occurrenceId,
        config,
        typeof argument === "string" ? argument : "",
        {
          remainingMs,
          signal,
        },
        session,
      );
    });
    await this.show(occurrenceId, scope, config);
    return { status: "shown" };
  }

  private async guard(work: () => Promise<string>): Promise<string> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return error.message;
    }
  }

  private async run(
    occurrenceId: string,
    config: Configuration,
    text: string,
    budget: Budget,
    session: Session,
  ): Promise<string> {
    const [verb = "start", ...rest] = words(text.trim());
    switch (verb) {
      case "start":
        await this.startServer(occurrenceId, config, budget);
        return "";
      case "stop":
        await this.server.stop();
        return "Stopped.";
      case "restart":
        await this.server.stop();
        await this.startServer(occurrenceId, config, budget);
        return "";
      case "shot":
      case "shots": {
        let wanted: string | number | undefined;
        let page = session.page ?? config.path;
        for (const word of rest) {
          if (word.startsWith("/")) page = word;
          else if (/^\d+$/u.test(word)) wanted = Number(word);
          else wanted = word;
        }
        if (!isPagePath(page))
          throw new Refusal("The page must start with one / and have no spaces.");
        if (typeof wanted === "number" && (wanted < 200 || wanted > 3840))
          throw new Refusal("A width is 200 to 3840.");
        session.page = page;
        const sizes = verb === "shots" ? config.viewports : [pickViewport(config, wanted)];
        return this.takeAll(occurrenceId, config, sizes, page, budget);
      }
      default:
        throw new Refusal(USAGE);
    }
  }

  /** Pictures of one page at each size; stops at the first refusal. A browser hand-off becomes the notice. */
  private async takeAll(
    occurrenceId: string,
    config: Configuration,
    sizes: readonly Viewport[],
    page: string,
    budget: Budget,
  ): Promise<string> {
    for (const size of sizes) {
      const taken = await this.shoot(occurrenceId, config, size, page, budget);
      if ("kind" in taken) return taken.text;
    }
    return "";
  }

  /** A press or typed page in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"], signal: AbortSignal) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    this.opened.add(scope.sessionId);
    const session = this.session(scope);
    const budget = { remainingMs: params.remainingMs, signal };
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    session.notice = await this.guard(async () => {
      if (value.kind === "input" && nodeId === "page") {
        const typed = value.text.trim();
        if (typed === "") return "";
        const page = typed.startsWith("/") ? typed : `/${typed}`;
        if (!isPagePath(page))
          throw new Refusal("The page must start with one / and have no spaces.");
        session.page = page;
        return this.takeAll(occurrenceId, config, [pickViewport(config, undefined)], page, budget);
      }
      if (value.kind !== "press") return "Not changed: that action is not supported.";
      if (nodeId.startsWith("client:"))
        return "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      if (nodeId === "refresh") return "";
      if (nodeId === "start" || nodeId === "stop" || nodeId === "restart")
        return this.run(occurrenceId, config, nodeId, budget, session);
      if (nodeId === "shots" || verb === "shot")
        return this.run(
          occurrenceId,
          config,
          verb === "shot" ? `shot ${rest}` : "shots",
          budget,
          session,
        );
      if (verb === "discard") return this.discard(rest) ? "Discarded." : "That picture is gone.";
      return "That action is no longer available.";
    });
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
