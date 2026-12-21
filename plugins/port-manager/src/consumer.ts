import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { FILTER_BYTES, newSession, screen, type Session, type Shown } from "./panel.ts";
import { Ports, Refusal, urlOf } from "./ports.ts";
import { realSystem, type System } from "./system.ts";
import { describeFate, free, list, protect, refused, terminate } from "./tools.ts";

export type { Registration, Request } from "./host.ts";
const OFF = "port-manager is turned off in its settings.";

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly sessions = new Map<string, Session>();
  private readonly host: Host;
  private readonly ports: Ports;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registration: Registration,
    workspace: string,
    private readonly drawn: Drawn,
    private readonly sys: System = realSystem,
  ) {
    this.host = new Host(instance, request);
    this.ports = new Ports(sys, workspace);
  }

  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.host.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.configs.size > 16) this.configs.clear();
    this.configs.set(scope.configRevision, config);
    return config;
  }

  private session(sessionId: string, config: Configuration): Session {
    let session = this.sessions.get(sessionId);
    if (!session) {
      session = newSession(config);
      this.sessions.set(sessionId, session);
    }
    return session;
  }

  /** Lists the ports again and publishes the panel; a missing command is shown in the panel. */
  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    session: Session,
    notice: string,
  ) {
    const plain = (text: string): Shown => ({
      nodes: [
        { kind: "text", nodeId: "notice", text },
        { kind: "button", nodeId: "refresh", label: config.refreshLabel },
      ],
      summary: text,
    });
    let shown: Shown;
    if (!config.enabled) shown = plain(OFF);
    else
      try {
        const snapshot = await this.ports.scan(config);
        shown = screen(snapshot, session, config, this.drawn, this.sys.now(), notice);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        shown = plain(error.message);
      }
    await this.host.publish(occurrenceId, scope, this.registration, "ports", {
      requiredInteractions: interactionsOf(shown.nodes),
      fallback: shown.summary,
      root: { kind: "group", nodeId: "ports-panel", label: "Ports", children: shown.nodes },
    });
  }

  /** `/ports` shows the panel; `/ports <words>` filters it. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > FILTER_BYTES)
    )
      throw new Error("Use /ports [filter]");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const session = this.session(scope.sessionId, config);
    if (typeof argument === "string" && argument.trim() !== "") {
      session.filter = argument.trim();
      session.offset = 0;
    }
    await this.publish(occurrenceId, scope, config, session, "");
    return { status: "shown" };
  }

  /** A pick, a typed filter or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const session = this.session(scope.sessionId, config);
    let notice = "";
    try {
      if (!config.enabled) notice = OFF;
      else if (value.kind === "input" && nodeId === "filter") {
        session.filter = value.text.trim().slice(0, FILTER_BYTES);
        session.offset = 0;
      } else if (value.kind === "choice" && nodeId === "ports") {
        session.selected = value.optionId;
        session.pending = undefined;
      } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
      else notice = await this.press(config, session, nodeId);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      notice = error.message;
    }
    await this.publish(occurrenceId, scope, config, session, notice);
    return { status: notice.slice(0, 256) };
  }

  private async press(config: Configuration, session: Session, nodeId: string): Promise<string> {
    const chosen = session.known.find((l) => l.key === session.selected);
    switch (nodeId) {
      case "refresh":
        return "";
      case "scope":
        session.onlyWorkspace = !session.onlyWorkspace;
        session.offset = 0;
        return "";
      case "prev":
        session.offset = Math.max(0, session.offset - config.rowsShown);
        return "";
      case "next":
        session.offset += config.rowsShown;
        return "";
      case "open": {
        const url = chosen && urlOf(chosen, config);
        if (!url) return "Choose a TCP port first.";
        return (await this.open(config, url)) ?? `Opened ${url}.`;
      }
      case "stop":
      case "force": {
        if (!chosen) return "Choose a port first.";
        protect(chosen);
        session.pending = { key: chosen.key, force: nodeId === "force" };
        return config.confirmPanelActions ? "" : this.stop(config, session);
      }
      case "confirm":
        return session.pending ? this.stop(config, session) : "Nothing to confirm.";
      case "cancel":
        session.pending = undefined;
        return "Cancelled.";
      default:
        return nodeId.startsWith("client:")
          ? "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message."
          : "That action is no longer available.";
    }
  }

  /** Stops the pending row if it is still the same process on the same port (ports and pids get reused). */
  private async stop(config: Configuration, session: Session): Promise<string> {
    const { pending } = session;
    session.pending = undefined;
    if (!pending) return "";
    const now = (await this.ports.scan(config)).listeners.find((l) => l.key === pending.key);
    if (!now) return "That process is gone: nothing was stopped.";
    const ended = await terminate(this.ports, protect(now), config, pending.force);
    return describeFate(now, ended);
  }

  /** The system opener, or the `openCommand` setting, with the URL as its only argument. */
  private async open(config: Configuration, url: string): Promise<string | undefined> {
    const program =
      config.openCommand !== ""
        ? config.openCommand
        : this.sys.platform === "darwin"
          ? "open"
          : "xdg-open";
    const found = program.startsWith("/")
      ? program
      : (this.sys.find(program, config.path) ?? program);
    const failed = await this.sys.launch([found, url]);
    return failed === undefined ? undefined : `Could not open ${url}: ${failed}`;
  }

  /** The tools: `ports.list` (read-only) and `ports.free` (asks every call). */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "ports.list" && tool !== "ports.free") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    const type = tool === "ports.list" ? "ports" : tool;
    if (!config.enabled) return refused(type, OFF);
    try {
      return await (tool === "ports.list"
        ? list(this.ports, config, input)
        : free(this.ports, config, input));
    } catch (error) {
      if (error instanceof Refusal) return refused(type, error.message);
      throw error;
    }
  }
}
