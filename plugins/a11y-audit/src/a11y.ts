import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { audit } from "./audit.ts";
import type { Configuration } from "./config.ts";
import { USAGE } from "./declarations.ts";
import { Refusal } from "./engine.ts";
import type { Host } from "./host.ts";
import { toolOutput, refused } from "./output.ts";
import { panelChildren, type Drawn } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { summary, type Report } from "./report.ts";
import { parseTyped, pickTarget, type Target } from "./target.ts";

interface Session {
  report: Report | undefined;
  target: Target | undefined;
  notice: string;
}

/** The `/a11y` panel, command and `a11y.audit` tool over one audit routine. */
export class A11y {
  private readonly sessions = new Map<string, Session>();
  /** Sessions whose person opened /a11y: tool calls refresh their panel. */
  private readonly opened = new Set<string>();

  constructor(
    readonly host: Host,
    private readonly workspace: string,
    private readonly publisher: Publisher,
    private readonly drawn: Drawn,
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { report: undefined, target: undefined, notice: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren({ config, report: session.report, notice: session.notice, drawn: this.drawn }),
      session.notice || (session.report ? summary(session.report) : "Nothing audited yet."),
    );
  }

  /** Audits and remembers the result for the session's panel. */
  private async run(
    scope: PluginHostScope,
    config: Configuration,
    target: Target,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<Report> {
    const session = this.session(scope);
    session.target = target;
    const report = await audit(target, config, remainingMs, signal);
    session.report = report;
    return report;
  }

  /** The `a11y.audit` call; a refusal is a result, because a failed call reaches the model only as "denied". */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (!config.enabled)
        throw new Refusal("The accessibility audit is turned off in its settings.");
      if (!config.modelTool)
        throw new Refusal(
          "The model may not audit pages: modelTool is off in the plugin settings.",
        );
      const given = (input ?? {}) as { url?: unknown; path?: unknown };
      for (const value of [given.url, given.path])
        if (value !== undefined && typeof value !== "string")
          throw new Refusal("url and path are text.");
      const target = pickTarget(this.workspace, config, {
        url: given.url as string | undefined,
        path: given.path as string | undefined,
      });
      const report = await this.run(scope, config, target, remainingMs, signal);
      if (this.opened.has(scope.sessionId)) {
        this.session(scope).notice = "";
        await this.show(occurrenceId, scope, config).catch(() => undefined);
      }
      return toolOutput(report, config) as unknown as PluginHostJson;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refused(error.message) as unknown as PluginHostJson;
    }
  }

  /** Audits the typed or remembered target; the notice says how it went. */
  private async go(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    typed: string,
    remainingMs: number,
    signal: AbortSignal,
  ) {
    const session = this.session(scope);
    session.notice = "";
    try {
      if (!config.enabled)
        throw new Refusal("The accessibility audit is turned off in its settings.");
      const given = parseTyped(typed);
      const target =
        typed.trim() === "" && session.target
          ? session.target
          : pickTarget(this.workspace, config, given);
      await this.run(scope, config, target, remainingMs, signal);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
  }

  /** `/a11y [address or file]`. */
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
      (typeof argument !== "string" || argument.length > 1024)
    )
      throw new Error(USAGE);
    const config = await this.host.settings(occurrenceId, scope);
    this.opened.add(scope.sessionId);
    await this.go(
      occurrenceId,
      scope,
      config,
      typeof argument === "string" ? argument : "",
      remainingMs,
      signal,
    );
    return { status: "shown" };
  }

  /** A press or typed target in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"], signal: AbortSignal) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    this.opened.add(scope.sessionId);
    const session = this.session(scope);
    const audits =
      (value.kind === "input" && nodeId === "target") ||
      (value.kind === "press" && nodeId === "audit");
    if (audits)
      // `go` draws the panel itself.
      await this.go(
        occurrenceId,
        scope,
        config,
        value.kind === "input" ? value.text : "",
        params.remainingMs,
        signal,
      );
    else {
      session.notice =
        value.kind !== "press"
          ? "Not changed: that action is not supported."
          : nodeId.startsWith("client:")
            ? "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message."
            : "That action is no longer available.";
      await this.show(occurrenceId, scope, config);
    }
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
