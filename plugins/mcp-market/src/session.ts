import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { CATEGORIES, type Configuration } from "./config.ts";
import { IDLE } from "./declarations.ts";
import { panelDelivery } from "./delivery.ts";
import { MarketError, type Host } from "./host.ts";
import { installedIn, load, planChange, planInstall, type Change, type Loaded } from "./install.ts";
import { interactionsOf } from "./nodes.ts";
import { panelChildren, type PanelState, type View } from "./panel.ts";
import { search, type Found } from "./registry.ts";

interface Session {
  view: View;
  query: string;
  category: string;
  notice: string;
  /** The last search with what it was for, so a press that changes nothing asks no registry. */
  found: { key: string; value: Found } | undefined;
  pending: PanelState["plan"];
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** The /mcp-market panel: per-session search, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly badges: boolean,
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        view: "browse",
        query: "",
        category: "",
        notice: "",
        found: undefined,
        pending: undefined,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** The config file, or why it cannot be read as one. */
  private file(config: Configuration): Loaded | string {
    try {
      return load(this.workspace, config.configPath);
    } catch (error) {
      if (error instanceof MarketError) return error.message;
      throw error;
    }
  }

  /** Draws the panel; one publication at a time, each needing the revision the last one made. */
  publish(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    let found: Found | undefined;
    let notice = session.notice;
    let installed: PanelState["installed"];
    if (session.view === "browse") {
      const key = JSON.stringify([session.query, session.category, scope.configRevision]);
      if (session.found?.key !== key)
        session.found = {
          key,
          value: await search(
            this.host,
            occurrenceId,
            config,
            {
              text: session.query,
              category: CATEGORIES.find((one) => one === session.category) ?? "",
            },
            config.resultsShown,
          ),
        };
      found = session.found.value;
    } else {
      const loaded = this.file(config);
      if (typeof loaded === "string") notice = loaded;
      else installed = installedIn(loaded.doc);
    }
    const children = panelChildren({
      config,
      view: session.view,
      query: session.query,
      category: session.category,
      notice,
      found,
      plan: session.pending,
      installed,
      badges: this.badges,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        notice === "" ? IDLE : notice,
        "MCP servers",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new MarketError(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Writes the file text once the person approves it in the host's dock. */
  private async write(occurrenceId: string, loaded: Loaded, next: string): Promise<void> {
    const result = await this.host.effect(
      occurrenceId,
      { kind: "workspace.write", path: loaded.file, expectedDigest: loaded.digest, newText: next },
      120_000,
    );
    if (result.status !== "completed")
      throw new MarketError(
        `The write was ${result.status}${result.reason ? ` (${result.reason})` : ""}; nothing was changed.`,
      );
  }

  private async confirm(occurrenceId: string, session: Session, config: Configuration) {
    const pending = session.pending;
    if (!pending) throw new MarketError("Nothing is waiting to be installed.");
    const loaded = this.file(config);
    if (typeof loaded === "string") throw new MarketError(loaded);
    if (loaded.digest !== pending.plan.loaded.digest)
      throw new MarketError(
        `${loaded.label} changed since the plan was shown. Press Install again.`,
      );
    session.pending = undefined;
    await this.write(occurrenceId, loaded, pending.plan.next);
    return `Wrote ${pending.plan.key} to ${loaded.label}.`;
  }

  private async change(occurrenceId: string, config: Configuration, change: Change, key: string) {
    const loaded = this.file(config);
    if (typeof loaded === "string") throw new MarketError(loaded);
    await this.write(occurrenceId, loaded, planChange(loaded, change, key));
    return { on: "Turned on", off: "Turned off", rm: "Removed" }[change] + ` ${key}.`;
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    let notice = "";
    try {
      if (value.kind === "input" && nodeId === "search") {
        session.query = value.text.trim().slice(0, 100);
        session.view = "browse";
      } else if (value.kind === "press" && nodeId === "category") {
        const order = ["", ...config.categories];
        session.category = order[(order.indexOf(session.category) + 1) % order.length] ?? "";
      } else if (value.kind === "choice" && nodeId === "view") {
        session.view = value.optionId === "installed" ? "installed" : "browse";
        session.pending = undefined;
      } else if (value.kind === "press") {
        const [verb = "", ...rest] = nodeId.split(":");
        const target = rest.join(":");
        if (verb === "install") {
          const server = session.found?.value.servers[Number(target)];
          if (!server) throw new MarketError("That list changed; search again.");
          const loaded = this.file(config);
          if (typeof loaded === "string") throw new MarketError(loaded);
          session.pending = { server, plan: planInstall(loaded, server) };
        } else if (verb === "cancel") session.pending = undefined;
        else if (verb === "confirm") notice = await this.confirm(occurrenceId, session, config);
        else if (verb === "on" || verb === "off" || verb === "rm")
          notice = await this.change(occurrenceId, config, verb, target);
        else notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof MarketError)) throw error;
      notice = error.message;
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /** `/mcp-market`, `/mcp-market installed` or `/mcp-market <search>`; the panel opens in every case. */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const said = argument.trim().slice(0, 100);
    session.notice = "";
    session.pending = undefined;
    session.view = said === "installed" ? "installed" : "browse";
    if (said !== "installed") session.query = said;
    await this.publish(occurrenceId, scope, config);
    return "shown";
  }
}
