import { isRecord, type PluginHostMethodMap, type PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { IDLE } from "./declarations.ts";
import type { Draft } from "./draft.ts";
import { DocsError, type Host } from "./host.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { applyId, panelChildren, type PanelState } from "./panel.ts";
import { execute, modeOf, MODES, type Mode, type Run } from "./run.ts";

interface Session {
  mode: Mode | undefined;
  path: string;
  run: Run | undefined;
  notice: string;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** The /docs-gen panel: per-session subcommand and path, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly drawn: Drawn,
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { mode: undefined, path: "", run: undefined, notice: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** Drafts again from the session's mode and path; a refusal becomes the notice and drops the old draft. */
  private async refresh(session: Session, config: Configuration): Promise<void> {
    if (session.mode === undefined) return;
    try {
      session.run = await execute(this.workspace, session.mode, session.path, config);
    } catch (error) {
      if (!(error instanceof DocsError)) throw error;
      session.run = undefined;
      session.notice = error.message;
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
    const state: PanelState = {
      config,
      notice: session.notice,
      run: session.run,
      mode: session.mode,
      pathField: session.path,
      drawn: this.drawn,
    };
    const children = panelChildren(state);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        session.notice || session.run?.summary || IDLE,
        "Documentation generator",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new DocsError(`presentation.publish: ${result.status}`);
    const revision = isRecord(result.value) ? result.value["revision"] : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Writes drafts one by one; each write is the host's to approve or decline. */
  private async apply(occurrenceId: string, drafts: readonly Draft[]): Promise<string> {
    const notes: string[] = [];
    let written = 0;
    for (const draft of drafts) {
      try {
        const result = await this.host.write(occurrenceId, draft);
        if (result.status === "written") written++;
        else notes.push(`${draft.label} was not written: ${result.reason}.`);
      } catch (error) {
        if (!(error instanceof DocsError)) throw error;
        notes.push(`${draft.label}: ${error.message}`);
      }
    }
    return [written > 0 ? `Wrote ${written} file${written === 1 ? "" : "s"}.` : "", ...notes]
      .filter(Boolean)
      .join(" ");
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const drafts = session.run?.drafts ?? [];
    if (value.kind === "choice" && nodeId === "mode") {
      const mode = MODES.find((item) => item === value.optionId);
      if (mode === undefined) session.notice = "That action is no longer available.";
      else {
        session.mode = mode;
        await this.refresh(session, config);
      }
    } else if (value.kind === "input" && nodeId === "path") {
      session.path = value.text.trim();
      await this.refresh(session, config);
    } else if (value.kind === "press" && nodeId === "run") await this.refresh(session, config);
    else if (value.kind === "press" && (nodeId === "apply-all" || nodeId.startsWith("apply:"))) {
      const chosen =
        nodeId === "apply-all"
          ? drafts.filter((draft) => draft.problem === "" && draft.before !== draft.after)
          : drafts.filter((_, at) => applyId(at) === nodeId);
      if (chosen.length === 0) session.notice = "That draft is no longer available. Draft again.";
      else {
        session.notice = await this.apply(occurrenceId, chosen);
        // The files changed: draft again so the panel shows what is left.
        const note = session.notice;
        await this.refresh(session, config);
        session.notice = session.notice || note;
      }
    } else session.notice = "That action is no longer available.";
    await this.publish(occurrenceId, scope, config);
    return session.notice.slice(0, 256) || "ok";
  }

  /**
   * `/docs-gen readme [path]`, `api <path>`, `changelog-entry [path]`, `explain [folder]`. The panel opens in every case,
   * with what happened as its notice.
   */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    session.notice = "";
    if (said === "") {
      session.notice = IDLE;
      session.run = undefined;
    } else {
      const mode = modeOf(word);
      if (mode === undefined) session.notice = `Unknown subcommand “${word}”. ${IDLE}`;
      else {
        session.mode = mode;
        session.path = rest;
        await this.refresh(session, config);
      }
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || session.run?.summary || "shown";
  }
}
