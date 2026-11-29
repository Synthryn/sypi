import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { flyCli, type Cli } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { detect, installed } from "./detect.ts";
import type { Host } from "./host.ts";
import {
  ACTIONS,
  DeployError,
  type Action,
  type Deployment,
  type Lines,
  type Listing,
  type Project,
} from "./models.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { IDLE, panelChildren, projectKey, SEARCH_BYTES, type Staged, type View } from "./panel.ts";
import { PROVIDER, type Context } from "./providers.ts";
import { tailOf } from "./tools.ts";

interface Session {
  /** `provider:name` of the project shown. */
  project: string;
  selected: string;
  search: string;
  notice: string;
  staged: Staged | undefined;
  listing: Listing | undefined;
  error: string;
  logs: Lines | undefined;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** The /deploy panel: per-session choices, what its buttons do, and every approval. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly drawn: Drawn,
    private readonly now: () => number = Date.now,
    private readonly cliFor: (config: Configuration) => Cli = (config) => flyCli(config),
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        project: "",
        selected: "",
        search: "",
        notice: "",
        staged: undefined,
        listing: undefined,
        error: "",
        logs: undefined,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private context(occurrenceId: string, config: Configuration): Context {
    return { net: this.host.net(occurrenceId, config), cli: this.cliFor(config), config };
  }

  private current(session: Session, projects: readonly Project[]): Project | undefined {
    return projects.find((p) => projectKey(p) === session.project) ?? projects[0];
  }

  /** Fetches the project's deployments (and the open one's log); a provider's refusal becomes the panel's error line. */
  private async load(
    occurrenceId: string,
    session: Session,
    config: Configuration,
    project: Project,
    logs: boolean,
  ) {
    const context = this.context(occurrenceId, config);
    const provider = PROVIDER[project.provider];
    session.error = "";
    try {
      session.listing = await provider.list(context, project);
      const open = session.listing.items.find((d) => d.id === session.selected);
      if (!open) {
        session.selected = "";
        session.logs = undefined;
      } else if (logs) session.logs = await provider.logs(context, project, open);
    } catch (error) {
      if (!(error instanceof DeployError)) throw error;
      session.error = error.message;
      session.listing = undefined;
      session.logs = undefined;
    }
  }

  private build(session: Session, config: Configuration, projects: readonly Project[]): View {
    const project = this.current(session, projects);
    const selected = session.listing?.items.find((d) => d.id === session.selected);
    const filtered = session.logs && tailOf(session.logs, config.logLines, session.search);
    return {
      config,
      drawn: this.drawn,
      now: this.now(),
      notice: session.notice,
      projects,
      project,
      cli: installed(config),
      listing: session.listing,
      error: session.error,
      selected,
      logs: filtered && {
        lines: filtered.lines,
        matched: filtered.matched,
        truncated: session.logs?.truncated ?? false,
      },
      search: session.search,
      staged: session.staged,
      actions: project ? PROVIDER[project.provider].actions : [],
    };
  }

  /** Draws the panel; one publication at a time, each needing the revision the last one made. */
  private publish(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const view = this.build(session, config, detect(this.workspace, config));
    const children = panelChildren(view);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        session.notice || (view.project ? `${view.project.provider} ${view.project.name}` : IDLE),
        "Deployments",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new DeployError(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Stages a change for approval; the deployment must be one the panel lists. */
  private stage(session: Session, projects: readonly Project[], action: Action): string {
    const project = this.current(session, projects);
    const deployment: Deployment | undefined = session.listing?.items.find(
      (d) => d.id === session.selected,
    );
    if (!project || !deployment) return "Open a deployment first.";
    if (!PROVIDER[project.provider].actions.includes(action))
      return `${action} is not available for this provider.`;
    session.staged = { action, project, deployment };
    return "";
  }

  /** Runs the staged change once; it is consumed before the request so a second press cannot repeat it. */
  private async approve(
    occurrenceId: string,
    session: Session,
    config: Configuration,
  ): Promise<string> {
    const { staged } = session;
    session.staged = undefined;
    if (!staged) return "Nothing is waiting for approval.";
    try {
      return await PROVIDER[staged.project.provider].act(
        this.context(occurrenceId, config),
        staged.project,
        staged.action,
        staged.deployment,
      );
    } catch (error) {
      if (!(error instanceof DeployError)) throw error;
      return `Not done: ${error.message}`;
    }
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const projects = detect(this.workspace, config);
    const project = this.current(session, projects);
    session.notice = "";
    let reload: "none" | "list" | "all" = "none";
    if (value.kind === "choice" && nodeId === "project") {
      session.project = value.optionId;
      Object.assign(session, {
        selected: "",
        search: "",
        staged: undefined,
        listing: undefined,
        logs: undefined,
      });
      reload = "list";
    } else if (value.kind === "choice" && nodeId === "deployment") {
      session.selected = value.optionId;
      Object.assign(session, { search: "", staged: undefined, logs: undefined });
      reload = "all";
    } else if (value.kind === "input" && nodeId === "search") {
      session.search = value.text.trim().slice(0, SEARCH_BYTES);
    } else if (value.kind === "press" && nodeId === "refresh") {
      session.staged = undefined;
      reload = "all";
    } else if (value.kind === "press" && nodeId.startsWith("act:")) {
      const asked = nodeId.slice(4);
      session.notice = ACTIONS.includes(asked as Action)
        ? this.stage(session, projects, asked as Action)
        : "That action is no longer available.";
    } else if (value.kind === "press" && nodeId === "cancel") {
      session.staged = undefined;
      session.notice = "Cancelled; nothing was sent.";
    } else if (value.kind === "press" && nodeId === "approve") {
      session.notice = await this.approve(occurrenceId, session, config);
      reload = "all";
    } else session.notice = "That action is no longer available.";
    if (reload !== "none" && project !== undefined) {
      const at = this.current(session, projects) ?? project;
      await this.load(occurrenceId, session, config, at, reload === "all");
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice.slice(0, 256) || "ok";
  }

  /** `/deploy [provider|project]`: the panel; words pick the project. */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const projects = detect(this.workspace, config);
    const word = argument.trim().toLowerCase();
    session.notice = "";
    if (word !== "" && word !== "refresh") {
      const match = projects.find(
        (p) =>
          projectKey(p).toLowerCase() === word ||
          p.provider === word ||
          p.name.toLowerCase() === word,
      );
      if (match) {
        session.project = projectKey(match);
        Object.assign(session, { selected: "", search: "", listing: undefined, logs: undefined });
      } else
        session.notice = `No project “${argument.trim()}”. Found: ${projects.map(projectKey).join(", ") || "none"}.`;
    }
    session.staged = undefined;
    const project = this.current(session, projects);
    if (project) {
      session.project = projectKey(project);
      await this.load(occurrenceId, session, config, project, true);
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || session.error || "shown";
  }
}
