import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { isRecord, type PluginHostMethodMap, type PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { IDLE } from "./declarations.ts";
import { HttpError, type Host } from "./host.ts";
import { parseAny } from "./imports.ts";
import { changeEnv, deleteRequest, importInto, saveRequest } from "./ops.ts";
import { panelChildren, requestIds, type Editor, type Last, type PanelState } from "./panel.ts";
import { headerList } from "./request.ts";
import { compare } from "./result.ts";
import type { Runner } from "./runner.ts";
import { savedKey, StoreError, type Run, type Store } from "./store.ts";

interface Session {
  collection: string;
  notice: string;
  selected: string | undefined;
  confirm: string | undefined;
  deleting: string | undefined;
  response: Last | undefined;
  editor: Editor | undefined;
  history: PanelState["history"];
  order: string[];
  opened: boolean;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];
const MAX_IMPORT_BYTES = 256 * 1024;

/** A .http or .rest file inside the workspace, as text. */
export function readImportFile(workspace: string, path: string): string {
  const full = resolve(workspace, path);
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new HttpError(`No file ${path} in the workspace.`);
  }
  const inside = relative(realpathSync(workspace), real);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new HttpError("Only files inside the workspace can be imported.");
  if (![".http", ".rest"].includes(extname(real).toLowerCase()))
    throw new HttpError(
      "Only .http and .rest files can be imported; paste a curl command as text.",
    );
  if (statSync(real).size > MAX_IMPORT_BYTES)
    throw new HttpError("That file is larger than 256 KB.");
  return readFileSync(real, "utf8");
}

/** The /http panel: per-session state, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    private readonly runner: Runner,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  session(scope: PluginHostScope, config: Configuration): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        collection: config.defaultCollection,
        notice: "",
        selected: undefined,
        confirm: undefined,
        deleting: undefined,
        response: undefined,
        editor: undefined,
        history: undefined,
        order: [],
        opened: false,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private state(session: Session, config: Configuration): PanelState {
    const data = this.store.collection(session.collection);
    return {
      config,
      now: this.clock(),
      collection: session.collection,
      collections: this.store.collectionNames(),
      data,
      last: (name) => this.store.runs(savedKey(session.collection, name)).at(-1),
      notice: session.notice,
      selected: session.selected,
      confirm: session.confirm,
      deleting: session.deleting,
      response: session.response,
      editor: session.editor,
      history: session.history,
      lines: 40,
    };
  }

  /** Draws the panel; one publication at a time, each needing the revision the last one made. */
  publish(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope, config);
    const state = this.state(session, config);
    session.order = requestIds(state.data, config.requestsShown);
    const children = panelChildren(state);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.host.effect(
      occurrenceId,
      {
        kind: "presentation.publish",
        registrationId: this.view.registrationId,
        expectedRevision: this.revisions.get(key) ?? this.view.revision,
        delivery: panelDelivery(
          this.host.instance,
          scope,
          children,
          session.notice === "" ? IDLE : session.notice,
          `Collection ${session.collection}`,
        ),
      },
      5000,
    );
    if (result.status !== "completed")
      throw new HttpError(`presentation.publish: ${result.status}`);
    const revision = isRecord(result.value) ? result.value["revision"] : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /** A tool call changed what the panel tells: redraw it when the person has it open. */
  async refresh(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.session(scope, config).opened) return;
    await this.publish(occurrenceId, scope, config).catch(
      (error: unknown) =>
        void process.stderr.write(`http-client: panel: ${String(error).slice(0, 300)}\n`),
    );
  }
  show(session: Session, last: Last) {
    session.response = last;
  }

  private selectedRequest(session: Session) {
    const name = session.selected;
    const found =
      name === undefined ? undefined : this.store.collection(session.collection).requests[name];
    if (found === undefined) throw new HttpError("Pick a saved request first.");
    return found;
  }
  private async runSaved(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    name: string,
  ) {
    const saved = this.store.collection(session.collection).requests[name];
    if (saved === undefined) throw new HttpError(`No saved request “${name}”.`);
    const done = await this.runner.perform(occurrenceId, config, {
      collection: session.collection,
      draft: {
        method: saved.method,
        url: saved.url,
        headers: saved.headers,
        body: saved.body,
      },
      key: savedKey(session.collection, name),
      label: name,
    });
    session.response = done.last;
    session.history = undefined;
    return `${done.last.status} · ${done.last.summary}`;
  }
  private openHistory(session: Session, name: string) {
    const runs = this.store.runs(savedKey(session.collection, name));
    const [older, newer] = runs.slice(-2) as [Run | undefined, Run | undefined];
    const diff = older && newer ? compare(older, newer) : undefined;
    session.history = {
      title: name,
      runs,
      summary: diff?.summary ?? "",
      patch: diff?.body.patch ?? "",
    };
  }
  private editorOf(
    saved:
      | {
          name: string;
          method: string;
          url: string;
          headers: Readonly<Record<string, string>>;
          body: string;
        }
      | undefined,
  ): Editor {
    return saved
      ? {
          original: saved.name,
          name: saved.name,
          method: saved.method,
          url: saved.url,
          headers: saved.headers,
          body: saved.body,
        }
      : {
          original: "",
          name: "",
          method: "GET",
          url: "",
          headers: {},
          body: "",
        };
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope, config);
    session.opened = true;
    let notice = "";
    const [verb = "", rest = ""] = nodeId.split(":");
    const typed = value.kind === "input" ? value.text : "";
    try {
      const editor = session.editor;
      if (value.kind === "choice" && nodeId === "pick") {
        session.selected = session.order[Number(value.optionId.slice(1)) - 1];
        session.confirm = undefined;
        session.deleting = undefined;
        session.history = undefined;
      } else if (value.kind === "choice" && nodeId === "env")
        notice = changeEnv(this.store, session.collection, {
          env: value.optionId,
          activate: true,
        });
      else if (value.kind === "choice" && nodeId === "ed-method" && editor)
        session.editor = { ...editor, method: value.optionId };
      else if (value.kind === "input" && nodeId === "ed-name" && editor)
        session.editor = { ...editor, name: typed.trim() };
      else if (value.kind === "input" && nodeId === "ed-url" && editor)
        session.editor = { ...editor, url: typed.trim() };
      else if (value.kind === "input" && nodeId === "ed-body" && editor)
        session.editor = { ...editor, body: typed };
      else if (value.kind === "input" && nodeId === "ed-header" && editor && typed.trim() !== "")
        session.editor = {
          ...editor,
          headers: { ...editor.headers, ...headerList([typed]) },
        };
      else if (value.kind === "input" && nodeId === "var" && typed.trim() !== "") {
        const at = typed.indexOf("=");
        if (at < 1) throw new HttpError("Write a variable as name=value (name= removes it).");
        const data = this.store.collection(session.collection);
        const name = typed.slice(0, at).trim();
        const text = typed.slice(at + 1);
        notice = changeEnv(this.store, session.collection, {
          env: data.env === "" ? "default" : data.env,
          name,
          ...(text === "" ? { remove: true } : { value: text }),
        });
      } else if (value.kind === "input" && nodeId === "newenv" && typed.trim() !== "")
        notice = changeEnv(this.store, session.collection, {
          env: typed.trim(),
          activate: true,
        });
      else if (value.kind === "input" && nodeId === "import" && typed.trim() !== "") {
        const source = /^\s*curl\s/u.test(typed)
          ? typed
          : readImportFile(this.workspace, typed.trim());
        const done = importInto(this.store, session.collection, parseAny(source), false);
        notice = `Imported ${done.names.length} request${done.names.length === 1 ? "" : "s"}.${done.notes.length > 0 ? ` ${done.notes.join(" ")}` : ""}`;
        session.selected = done.names[0] ?? session.selected;
      } else if (value.kind === "press") {
        if (nodeId === "run") {
          const saved = this.selectedRequest(session);
          if (saved.method.toUpperCase() === "GET")
            notice = await this.runSaved(occurrenceId, config, session, saved.name);
          else session.confirm = saved.name;
        } else if (nodeId === "send" && session.confirm !== undefined) {
          const name = session.confirm;
          session.confirm = undefined;
          notice = await this.runSaved(occurrenceId, config, session, name);
        } else if (nodeId === "cancel") {
          session.confirm = undefined;
          session.deleting = undefined;
        } else if (nodeId === "edit") session.editor = this.editorOf(this.selectedRequest(session));
        else if (nodeId === "new") session.editor = this.editorOf(undefined);
        else if (nodeId === "delete") session.deleting = this.selectedRequest(session).name;
        else if (nodeId === "delete-confirm" && session.deleting !== undefined) {
          session.deleting = undefined;
          notice = deleteRequest(
            this.store,
            session.collection,
            this.selectedRequest(session).name,
          );
          this.store.forget(savedKey(session.collection, session.selected as string));
          session.selected = undefined;
        } else if (nodeId === "history")
          this.openHistory(session, this.selectedRequest(session).name);
        else if (nodeId === "history-close") session.history = undefined;
        else if (verb === "ed-hrm" && editor)
          session.editor = {
            ...editor,
            headers: Object.fromEntries(
              Object.entries(editor.headers).filter((_, at) => at !== Number(rest)),
            ),
          };
        else if (nodeId === "ed-cancel") session.editor = undefined;
        else if (nodeId === "ed-save" && editor) {
          const name = editor.name;
          if (name === "" || editor.url === "")
            throw new HttpError("A request needs a name and a URL.");
          notice = saveRequest(
            this.store,
            session.collection,
            {
              name,
              method: editor.method,
              url: editor.url,
              headers: editor.headers,
              body: editor.body,
              description: "",
            },
            editor.original === "" ? undefined : editor.original,
          );
          session.selected = name;
          session.editor = undefined;
        } else if (nodeId !== "refresh") notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      notice = error instanceof Error ? error.message : String(error);
      if (error instanceof StoreError || error instanceof HttpError) {
        session.confirm = undefined;
        session.deleting = undefined;
      }
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /** `/http` or `/http <collection>`. */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope, config);
    session.opened = true;
    const wanted = argument.trim();
    try {
      if (wanted !== "") {
        if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/u.test(wanted))
          throw new HttpError(
            "A collection name is up to 48 letters, digits, spaces, dots, dashes or underscores.",
          );
        session.collection = wanted;
        session.selected = undefined;
        session.history = undefined;
      }
      session.notice = "";
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || "shown";
  }
}
