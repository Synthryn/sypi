import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { inside, SPEC_EXTENSION, type Entry, type Library } from "./library.ts";
import { lint } from "./lint.ts";
import { panelChildren, summaryText, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { build, draftFor, fieldsOf, serversFor, type Draft } from "./request.ts";
import { stage, transmit } from "./send.ts";
import { Refusal, type Operation, type Spec } from "./spec.ts";
import { operation, refusal, search, specsFor, validate, type Ask, type Result } from "./tools.ts";
import { blankSession, rows, tagOf, type Session } from "./tree.ts";

const json = (value: Result): PluginHostJson => toHostJson(value);
/** A published view travels in one 64 KiB frame; stay clear of it. */
const FRAME = 56000;

/** The tools, the /openapi command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: Host,
    private readonly library: Library,
    private readonly publisher: Publisher,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = blankSession();
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled) return json(refusal("The openapi plugin is turned off in its settings."));
    const ask = (input ?? {}) as Ask;
    try {
      const { specs } = await specsFor(
        this.library,
        config,
        ask.spec,
        this.host.fetcher(occurrenceId, remainingMs),
      );
      if (tool === "openapi_search") return json(search(specs, ask, config));
      if (tool === "openapi_describe") return json(operation(specs, ask.id ?? "", config));
      if (tool === "openapi_validate") return json(validate(specs, config));
      throw new Error("Unknown handler");
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return json(refusal(error.message));
    }
  }

  /** The draft of an operation's form: made once, then edited. */
  private draft(session: Session, spec: Spec, op: Operation, config: Configuration): Draft {
    const key = `${spec.name}|${op.key}`;
    let draft = session.drafts.get(key);
    if (!draft) {
      if (session.drafts.size >= 64) session.drafts.clear();
      draft = draftFor(op, spec, config);
      session.drafts.set(key, draft);
    }
    return draft;
  }

  private async view(occurrenceId: string, config: Configuration, session: Session): Promise<View> {
    const entries = await this.library.list(config, session.extra);
    const entry = entries.find((item) => item.name === session.spec) ?? entries[0];
    let spec: Spec | undefined;
    if (entry) {
      session.spec = entry.name;
      try {
        spec = await this.library.load(entry, config, this.host.fetcher(occurrenceId, 30000));
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        session.notice = error.message;
      }
    }
    const op = spec?.operations.find((item) => item.key === session.selected);
    const form = session.trying && spec && op ? { spec, op } : undefined;
    return {
      entries,
      spec,
      session,
      op,
      draft: form ? this.draft(session, form.spec, form.op, config) : undefined,
      issues: session.lint && spec ? lint(spec, config.lintIgnore) : [],
    };
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const view = await this.view(occurrenceId, config, session);
    let scale = 1;
    let children = panelChildren(view, config, this.publisher.drawn, scale);
    while (Buffer.byteLength(JSON.stringify(children)) > FRAME && scale < 16) {
      scale *= 2;
      children = panelChildren(view, config, this.publisher.drawn, scale);
    }
    await this.publisher.panel(occurrenceId, scope, children, summaryText(view, config));
  }

  /** `/openapi [spec path | spec name | text to filter by]`. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 300)
    )
      throw new Error("Use /openapi [spec name or path] [text to filter by]");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const said = typeof argument === "string" ? argument.trim() : "";
    if (said !== "") await this.say(session, config, said);
    await this.show(occurrenceId, scope, config);
    return { status: "shown" };
  }

  /** A spec the person named, else words to filter the operations by. */
  private async say(session: Session, config: Configuration, said: string) {
    const entries = await this.library.list(config, session.extra);
    const named = entries.find((entry) => entry.name === said);
    if (named) return this.select(session, named);
    if (SPEC_EXTENSION.test(said)) {
      try {
        const { rel } = await inside(this.library.workspace, said);
        if (!session.extra.includes(rel) && session.extra.length < 8) session.extra.push(rel);
        return this.select(session, { name: rel, kind: "file" });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        session.notice = error.message;
        return;
      }
    }
    session.filter = said;
    session.offset = 0;
  }

  private select(session: Session, entry: Entry) {
    Object.assign(session, {
      spec: entry.name,
      selected: undefined,
      offset: 0,
      filter: "",
      trying: false,
    });
  }

  /** A press, a choice or typed text in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    try {
      await this.apply(occurrenceId, config, session, nodeId, value);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }

  private async apply(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    nodeId: string,
    value: PluginHostMethodMap["plugin.view.action"]["params"]["value"],
  ) {
    const entries = await this.library.list(config, session.extra);
    const entry = entries.find((item) => item.name === session.spec) ?? entries[0];
    const spec = entry
      ? await this.library.load(entry, config, this.host.fetcher(occurrenceId, 30000))
      : undefined;
    const op = spec?.operations.find((item) => item.key === session.selected);
    const draft = spec && op ? this.draft(session, spec, op, config) : undefined;
    const typed = value.kind === "input" ? value.text : "";
    const set = (patch: Partial<Draft>) => {
      if (spec && op && draft) session.drafts.set(`${spec.name}|${op.key}`, { ...draft, ...patch });
    };
    // Whatever is pressed or typed retires the waiting card; Approve and Discard act on the one captured here.
    const staged = session.staged;
    session.staged = undefined;
    if (value.kind === "press") {
      if (nodeId === "refresh") {
        session.reply = undefined;
        session.drafts.clear();
      } else if (nodeId === "send" && spec && op && draft)
        session.staged = stage(build(op, draft), `${spec.name}|${op.key}`, config);
      else if (nodeId === "discard")
        session.notice = staged ? "Discarded: nothing was sent." : "Nothing to discard.";
      else if (nodeId === "approve") {
        if (!staged) throw new Refusal("Nothing to approve.");
        session.reply = await transmit(this.host, occurrenceId, config, staged);
      } else if (nodeId === "try") session.trying = !session.trying;
      else if (nodeId === "lint") session.lint = !session.lint;
      else if (nodeId === "reset" && spec && op)
        session.drafts.set(`${spec.name}|${op.key}`, draftFor(op, spec, config));
      else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else session.notice = "That action is no longer available.";
    } else if (value.kind === "input") {
      if (nodeId === "filter") Object.assign(session, { filter: typed.trim(), offset: 0 });
      else if (nodeId === "body") set({ body: typed });
      else if (nodeId.startsWith("arg:") && spec && op && draft) {
        const field = fieldsOf(op, config.tryFields)[Number(nodeId.slice(4))];
        if (field) set({ values: { ...draft.values, [field.key]: typed } });
      } else session.notice = "That action is no longer available.";
    } else if (value.kind === "choice") {
      const id = value.optionId;
      if (nodeId === "spec") {
        const picked = entries[Number(id)];
        if (picked) this.select(session, picked);
      } else if (nodeId === "tree" && spec) this.pickRow(session, spec, config, id);
      else if (nodeId === "server" && spec && op) {
        const url = serversFor(op, spec, config)[Number(id)];
        if (url !== undefined) set({ server: url });
      } else if (nodeId === "ctype" && op) {
        const body = op.body;
        const content = body?.contents[Number(id)];
        if (body && content && spec)
          set({
            type: content.type,
            body: draftFor({ ...op, body: { ...body, contents: [content] } }, spec, config).body,
          });
      } else session.notice = "That action is no longer available.";
    } else session.notice = "Not changed: that action is not supported.";
  }

  private pickRow(session: Session, spec: Spec, config: Configuration, id: string) {
    if (id === "prev") session.offset = Math.max(0, session.offset - config.panelRows);
    else if (id === "next") session.offset += config.panelRows;
    else if (id.includes("/o")) {
      const op = spec.operations[Number(id.slice(id.indexOf("/o") + 2))];
      if (op) session.selected = op.key;
    } else {
      const tag = tagOf(spec, id);
      const open = rows(spec, session, config).some((row) => row.id.startsWith(`${id}/`));
      if (tag !== undefined) session.opened[tag] = !open;
    }
  }
}
