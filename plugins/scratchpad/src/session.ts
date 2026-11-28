import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { IDLE } from "./declarations.ts";
import { PadError, type Host } from "./host.ts";
import { capture, resolve, writePad } from "./ops.ts";
import {
  fitsField,
  fromLine,
  interactionsOf,
  panelChildren,
  toLine,
  type Editor,
  type PanelState,
} from "./panel.ts";
import type { Pad, Store } from "./store.ts";

interface Session {
  selected: string | undefined;
  editor: Editor | undefined;
  confirm: boolean;
  notice: string;
  /** The names the panel's list shows, in order. */
  order: string[];
  opened: boolean;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** The /pad panel: per-session state, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        selected: undefined,
        editor: undefined,
        confirm: false,
        notice: "",
        order: [],
        opened: false,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private state(session: Session, config: Configuration): PanelState {
    const pads = this.store
      .all()
      .toSorted((a, b) =>
        config.sort === "name" ? a.name.localeCompare(b.name) : b.updated - a.updated,
      );
    const pinned = this.store.pinned();
    const selected = pads.find((pad) => pad.name === session.selected) ?? pinned ?? pads[0];
    session.selected = selected?.name;
    session.order = pads.map((pad) => pad.name);
    return {
      config,
      notice: session.notice,
      pads,
      selected,
      pinned,
      editor: session.editor,
      confirm: session.confirm,
    };
  }

  /** Draws the panel; one publication at a time, each needing the revision the last one made. */
  publish(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const children = panelChildren(this.state(session, config));
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        session.notice === "" ? IDLE : session.notice,
        "Scratchpad",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed") throw new PadError(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /** A tool call changed a pad: redraw the panel when the person has it open. */
  async refresh(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.session(scope).opened) return;
    await this.publish(occurrenceId, scope, config).catch(
      (error: unknown) =>
        void process.stderr.write(`scratchpad: panel: ${String(error).slice(0, 300)}\n`),
    );
  }

  private chosen(session: Session): Pad {
    const found = session.selected === undefined ? undefined : this.store.find(session.selected);
    if (found === undefined) throw new PadError("Pick a pad first.");
    return found;
  }
  private select(session: Session, name: string | undefined) {
    session.selected = name;
    session.confirm = false;
  }
  private editorOf(found: Pad | undefined): Editor {
    if (found === undefined) return { original: "", name: "", text: "" };
    return {
      original: found.name,
      name: found.name,
      text: fitsField(found.text) ? toLine(found.text) : undefined,
    };
  }
  private saveEditor(config: Configuration, session: Session, editor: Editor): string {
    const original = editor.original === "" ? undefined : this.store.find(editor.original);
    const text = editor.text === undefined ? (original?.text ?? "") : fromLine(editor.text);
    this.store.save(editor.name, text, config, original?.name);
    session.editor = undefined;
    this.select(session, editor.name);
    return original === undefined ? `Created “${editor.name}”.` : `Saved “${editor.name}”.`;
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    let notice = "";
    const typed = value.kind === "input" ? value.text : "";
    const editor = session.editor;
    const edit = (change: Partial<Editor>) => {
      if (editor) session.editor = { ...editor, ...change };
    };
    try {
      if (value.kind === "choice" && nodeId === "pick")
        this.select(session, session.order[Number(value.optionId.slice(1)) - 1]);
      else if (value.kind === "input" && nodeId === "add") {
        if (typed.trim() !== "")
          notice = writePad(
            this.store,
            config,
            this.chosen(session).name,
            fromLine(typed),
            "append",
          ).summary;
      } else if (value.kind === "input" && nodeId === "ed-name") edit({ name: typed.trim() });
      else if (value.kind === "input" && nodeId === "ed-text") edit({ text: typed });
      else if (value.kind === "press") {
        if (nodeId === "new") session.editor = this.editorOf(undefined);
        else if (nodeId === "edit") session.editor = this.editorOf(this.chosen(session));
        else if (nodeId === "ed-cancel") session.editor = undefined;
        else if (nodeId === "ed-save" && editor) notice = this.saveEditor(config, session, editor);
        else if (nodeId === "pin") {
          const found = this.chosen(session);
          this.store.pin(found.name);
          notice = `Pinned “${found.name}”.`;
        } else if (nodeId === "unpin") {
          this.store.pin(undefined);
          notice = "Unpinned.";
        } else if (nodeId === "delete") {
          this.chosen(session);
          session.confirm = true;
        } else if (nodeId === "cancel") session.confirm = false;
        else if (nodeId === "delete-yes") {
          const found = this.chosen(session);
          this.store.remove(found.name);
          this.select(session, undefined);
          notice = `Deleted “${found.name}”.`;
        } else if (nodeId !== "refresh") notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof PadError)) throw error;
      notice = error.message;
      session.confirm = false;
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /** `/pad-add <text>` from a context menu or the selection button: adds the text and shows the pad it went to. */
  async capture(occurrenceId: string, scope: PluginHostScope, text: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    try {
      const done = capture(this.store, config, text);
      this.select(session, done.name);
      session.notice = done.summary;
    } catch (error) {
      if (!(error instanceof PadError)) throw error;
      session.notice = error.message;
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice;
  }

  /**
   * `/pad` and `/pad <name>`: the panel, with that pad selected; a name no pad has starts the
   * new-pad form with it filled in. What happened is the panel's notice.
   */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    session.notice = "";
    session.editor = undefined;
    const word = argument.trim();
    if (word !== "") {
      const found = resolve(this.store.all(), word);
      if (found) this.select(session, found.name);
      else session.editor = { ...this.editorOf(undefined), name: word };
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || "shown";
  }
}
