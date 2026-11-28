import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { IDLE } from "./declarations.ts";
import { SnippetError, type Host } from "./host.ts";
import { exportTo, importFrom, matching, resolveRef } from "./ops.ts";
import {
  fitsField,
  fromLine,
  interactionsOf,
  panelChildren,
  toLine,
  type Editor,
  type PanelState,
} from "./panel.ts";
import { keep, parseSave } from "./keep.ts";
import { refOf, StoreError, tagsOf, type Snippet, type Store } from "./store.ts";
import { builtins } from "./vars.ts";

interface Session {
  query: string;
  filter: string;
  selected: string | undefined;
  values: Record<string, string>;
  editor: Editor | undefined;
  confirm: boolean;
  notice: string;
  /** The refs the panel's list shows, in order. */
  order: string[];
  opened: boolean;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];
const known = (error: unknown): error is Error =>
  error instanceof SnippetError || error instanceof StoreError;

/** The /snip panel: per-session state, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    /** Whether the client draws `code` nodes. */
    private readonly code: boolean,
    private readonly clock: () => number = Date.now,
  ) {}

  session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        query: "",
        filter: "",
        selected: undefined,
        values: {},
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
    const { snippets, problems } = this.store.all();
    const folders = [...new Set(snippets.map((snippet) => snippet.folder).filter(Boolean))];
    const tags = [...new Set(snippets.flatMap((snippet) => snippet.tags))];
    const matches = matching(
      snippets,
      {
        query: session.query,
        ...(session.filter.startsWith("t:") ? { tag: session.filter.slice(2) } : {}),
        ...(session.filter.startsWith("f:") ? { folder: session.filter.slice(2) } : {}),
      },
      config.sort,
    );
    session.order = matches.slice(0, config.listShown).map(refOf);
    const selected = snippets.find((snippet) => refOf(snippet) === session.selected);
    if (selected === undefined) session.selected = undefined;
    return {
      config,
      notice: session.notice,
      query: session.query,
      filter: session.filter,
      folders: folders.toSorted(),
      tags: tags.toSorted(),
      matches,
      total: snippets.length,
      selected,
      values: session.values,
      known: builtins(config, this.clock(), this.workspace),
      editor: session.editor,
      confirm: session.confirm,
      problems,
      code: this.code,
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
        "Snippets",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new SnippetError(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /** A tool call changed the library: redraw the panel when the person has it open. */
  async refresh(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.session(scope).opened) return;
    await this.publish(occurrenceId, scope, config).catch(
      (error: unknown) =>
        void process.stderr.write(`snippets: panel: ${String(error).slice(0, 300)}\n`),
    );
  }

  private chosen(session: Session): Snippet {
    const found = session.selected === undefined ? undefined : this.store.find(session.selected);
    if (found === undefined) throw new SnippetError("Pick a snippet first.");
    return found;
  }
  private select(session: Session, ref: string | undefined) {
    session.selected = ref;
    session.values = {};
    session.confirm = false;
  }
  private editorOf(found: Snippet | undefined): Editor {
    return found === undefined
      ? { original: "", name: "", folder: "", tags: "", description: "", body: "" }
      : {
          original: refOf(found),
          name: found.name,
          folder: found.folder,
          tags: found.tags.join(", "),
          description: found.description,
          body: fitsField(found.body) ? toLine(found.body) : undefined,
        };
  }
  private saveEditor(config: Configuration, session: Session, editor: Editor): string {
    const original = editor.original === "" ? undefined : this.store.find(editor.original);
    const body = editor.body === undefined ? (original?.body ?? "") : fromLine(editor.body);
    const draft = {
      name: editor.name,
      folder: editor.folder || (original === undefined ? config.defaultFolder : ""),
      tags: tagsOf(editor.tags),
      description: editor.description,
      language: original?.language ?? "",
      body,
    };
    const done = this.store.save(draft, original === undefined ? undefined : refOf(original));
    session.editor = undefined;
    this.select(session, refOf(draft));
    return `${done === "created" ? "Saved" : "Updated"} “${refOf(draft)}”.`;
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
      else if (value.kind === "choice" && nodeId === "filter")
        session.filter = value.optionId === "all" ? "" : value.optionId;
      else if (value.kind === "input" && nodeId === "search") session.query = typed.trim();
      else if (value.kind === "input" && nodeId.startsWith("var:"))
        session.values = { ...session.values, [nodeId.slice(4)]: typed };
      else if (value.kind === "input" && nodeId === "ed-name") edit({ name: typed.trim() });
      else if (value.kind === "input" && nodeId === "ed-folder") edit({ folder: typed.trim() });
      else if (value.kind === "input" && nodeId === "ed-tags") edit({ tags: typed });
      else if (value.kind === "input" && nodeId === "ed-desc") edit({ description: typed });
      else if (value.kind === "input" && nodeId === "ed-body") edit({ body: typed });
      else if (value.kind === "input" && nodeId === "import" && typed.trim() !== "") {
        const done = importFrom(
          this.store,
          this.workspace,
          typed.trim(),
          false,
          config.defaultFolder,
        );
        notice = `Imported ${done.names.length} snippet${done.names.length === 1 ? "" : "s"}.${done.notes.length > 0 ? ` ${done.notes.slice(0, 3).join(" ")}` : ""}`;
        this.select(session, done.names[0] ?? session.selected);
      } else if (value.kind === "press") {
        if (nodeId === "new") session.editor = this.editorOf(undefined);
        else if (nodeId === "edit") session.editor = this.editorOf(this.chosen(session));
        else if (nodeId === "ed-cancel") session.editor = undefined;
        else if (nodeId === "ed-save" && editor) notice = this.saveEditor(config, session, editor);
        else if (nodeId === "delete") {
          this.chosen(session);
          session.confirm = true;
        } else if (nodeId === "cancel") session.confirm = false;
        else if (nodeId === "delete-yes") {
          const found = this.chosen(session);
          this.store.remove(found);
          this.select(session, undefined);
          notice = `Deleted “${refOf(found)}”.`;
        } else if (nodeId === "export") {
          const state = this.state(session, config);
          notice = await exportTo(
            this.host,
            occurrenceId,
            this.workspace,
            config.exportPath,
            state.matches,
          );
        } else if (nodeId !== "refresh") notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!known(error)) throw error;
      notice = error.message;
      session.confirm = false;
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /** `/snip-new <text>`: the new-snippet form with the handed text as its body. */
  async capture(occurrenceId: string, scope: PluginHostScope, text: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    if (text.trim() === "") session.notice = "Nothing was handed over to save.";
    else if (!fitsField(text))
      session.notice = "That text is too long for the form; use /snip save <name> <text>.";
    else session.editor = { ...this.editorOf(undefined), body: toLine(text) };
    if (session.editor !== undefined) session.notice = "";
    await this.publish(occurrenceId, scope, config);
    return session.notice || "form";
  }

  /**
   * `/snip`, `/snip <name>`, `/snip save <name> <text>`, `/snip import <path>` and `/snip export [path]`.
   * The panel opens in every case, with what happened as its notice.
   */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    const [word = "", ...restWords] = argument.trim().split(/\s+/u);
    const rest = argument.trim().slice(word.length).trim();
    try {
      if (word === "save") {
        const done = keep(this.store, config, parseSave(rest, config.defaultFolder));
        this.select(session, done.ref);
        session.notice = done.summary;
      } else if (word === "import") {
        if (rest === "") throw new SnippetError("Use /snip import <path to a .md file or folder>.");
        const done = importFrom(this.store, this.workspace, rest, false, config.defaultFolder);
        this.select(session, done.names[0] ?? session.selected);
        session.notice = `Imported ${done.names.length} snippet${done.names.length === 1 ? "" : "s"}.${done.notes.length > 0 ? ` ${done.notes.slice(0, 3).join(" ")}` : ""}`;
      } else if (word === "export") {
        session.notice = await exportTo(
          this.host,
          occurrenceId,
          this.workspace,
          rest === "" ? config.exportPath : rest,
          this.store.all().snippets,
        );
      } else {
        if (word !== "") {
          this.select(
            session,
            refOf(resolveRef(this.store.all().snippets, [word, ...restWords].join(" "))),
          );
          session.query = "";
          session.filter = "";
        }
        session.notice = "";
      }
    } catch (error) {
      if (!known(error)) throw error;
      session.notice = error.message;
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || "shown";
  }
}
