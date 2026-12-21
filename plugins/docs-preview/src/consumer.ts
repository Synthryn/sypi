import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { fetcher } from "./external.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { Library } from "./library.ts";
import { checkLinks, type Report } from "./links.ts";
import type { Doc } from "./markdown.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { FILTER_BYTES } from "./panel.ts";
import { renderPage, type PageLink } from "./reader.ts";
import { goTo, newSession, openDoc, screen, type Session } from "./screen.ts";
import { check, checkInput } from "./tools.ts";

export type { Registration, Request } from "./host.ts";
const OFF = "docs-preview is turned off in its settings.";
const USAGE = "Use /reader [filter or path], or /reader check";

const blockAt = (doc: Doc, line: number) =>
  Math.max(
    0,
    doc.blocks.findLastIndex((block) => block.line <= line),
  );

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly sessions = new Map<string, Session>();
  private readonly host: Host;
  private readonly library: Library;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registration: Registration,
    workspace: string,
    private readonly drawn: Drawn,
    clock: () => number = Date.now,
  ) {
    this.host = new Host(instance, request);
    this.library = new Library(workspace, clock);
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

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    session: Session,
    notice: string,
  ) {
    const { nodes: children, summary } = screen(this.library, this.drawn, config, session, notice);
    await this.host.publish(occurrenceId, scope, this.registration, "docs", {
      requiredInteractions: interactionsOf(children),
      fallback: notice === "" ? summary : notice,
      root: { kind: "group", nodeId: "docs-panel", label: "Docs", children },
    });
  }

  private async runCheck(
    occurrenceId: string,
    config: Configuration,
    only?: string,
  ): Promise<Report> {
    // A path the caller names is checked wherever it is, not only under docRoots.
    const { docs } = this.library.scan(
      only === undefined ? config : { ...config, docRoots: [only] },
      true,
    );
    return checkLinks(
      this.library,
      config,
      docs,
      config.checkExternal ? fetcher(this.host, occurrenceId, config) : undefined,
    );
  }

  /** `/reader` resumes or lists; `/reader <words>` filters or, with one match, opens it; `/reader check` runs the link check. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > FILTER_BYTES)
    )
      throw new Error(USAGE);
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const session = this.session(scope.sessionId, config);
    const text = typeof argument === "string" ? argument.trim() : "";
    if (text.toLowerCase() === "check") {
      session.report = await this.runCheck(occurrenceId, config);
      session.checkOffset = 0;
      session.mode = "check";
    } else if (text !== "") {
      const [wanted = "", anchor = ""] = text.split("#");
      const docs = this.library.scan(config, true).docs;
      const exact =
        docs.find((path) => path === wanted) ??
        (this.library.doc(wanted, config) ? wanted : undefined);
      const near = docs.filter((path) => path.toLowerCase().includes(wanted.toLowerCase()));
      const path = exact ?? (near.length === 1 ? near[0] : undefined);
      const doc = path === undefined ? undefined : this.library.doc(path, config);
      if (path !== undefined && doc)
        openDoc(
          session,
          config,
          path,
          doc.headings.find((heading) => heading.slug === anchor)?.block ?? 0,
        );
      else {
        session.filter = text;
        session.docOffset = 0;
        session.mode = "index";
      }
    } else if (session.mode !== "doc") session.mode = "index";
    await this.publish(occurrenceId, scope, config, session, "");
    return { status: session.mode === "check" ? "checked" : session.mode };
  }

  /** A pick, a typed filter or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const session = this.session(scope.sessionId, config);
    let notice = "";
    if (!config.enabled) notice = OFF;
    else if (value.kind === "input" && nodeId === "filter") {
      session.filter = value.text.trim().slice(0, FILTER_BYTES);
      session.docOffset = 0;
    } else if (value.kind === "choice")
      notice = await this.pick(occurrenceId, config, session, nodeId, value.optionId);
    else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else notice = await this.press(occurrenceId, config, session, nodeId);
    await this.publish(occurrenceId, scope, config, session, notice);
    return { status: notice.slice(0, 256) };
  }

  private async press(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    nodeId: string,
  ) {
    switch (nodeId) {
      case "back":
        if (session.at > 0) goTo(session, session.at - 1);
        return "";
      case "forward":
        if (session.at < session.stack.length - 1) goTo(session, session.at + 1);
        return "";
      case "contents":
        session.toc = !session.toc;
        return "";
      case "docs":
        session.mode = "index";
        return "";
      case "check":
      case "recheck":
        session.report = await this.runCheck(occurrenceId, config);
        session.checkOffset = 0;
        session.mode = "check";
        return "";
      case "refresh":
        this.library.scan(config, true);
        return "";
      case "prev-docs":
        session.docOffset = Math.max(0, session.docOffset - config.docsShown);
        return "";
      case "next-docs":
        session.docOffset += config.docsShown;
        return "";
      case "prev-rows":
        session.checkOffset = Math.max(0, session.checkOffset - config.brokenShown);
        return "";
      case "next-rows":
        session.checkOffset += config.brokenShown;
        return "";
      case "prev":
        session.block = session.trail.pop() ?? Math.max(0, session.block - config.blocksShown);
        return "";
      case "next": {
        const entry = session.stack[session.at];
        const doc = entry ? this.library.doc(entry.path, config) : undefined;
        if (doc) {
          const next = renderPage(
            { config, drawn: this.drawn, library: this.library, path: entry?.path ?? "", doc },
            session.block,
          ).next;
          if (next < doc.blocks.length) {
            session.trail.push(session.block);
            session.block = next;
          }
        }
        return "";
      }
      default:
        return nodeId.startsWith("client:") || nodeId.startsWith("payload:")
          ? "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message."
          : "That action is no longer available.";
    }
  }

  private async pick(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    nodeId: string,
    id: string,
  ) {
    if (nodeId === "docs-list") {
      if (this.library.doc(id, config)) openDoc(session, config, id, 0);
      else return `${id} is missing or too large to read.`;
      return "";
    }
    if (nodeId === "toc" && id.startsWith("toc:")) {
      session.block = Number(id.slice(4)) || 0;
      session.trail = [];
      return "";
    }
    if (nodeId === "open" && id.startsWith("open:")) {
      const item = session.report?.broken[Number(id.slice(5))];
      const doc = item ? this.library.doc(item.file, config) : undefined;
      if (!item || !doc) return "That document moved: check again.";
      openDoc(session, config, item.file, blockAt(doc, item.line));
      return "";
    }
    if (nodeId === "links" && id.startsWith("link:"))
      return this.follow(occurrenceId, config, session, session.links[Number(id.slice(5)) - 1]);
    return "That choice is no longer available.";
  }

  /** Follows a link of the page: a document opens in the panel, another file in the editor. */
  private async follow(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    link: PageLink | undefined,
  ) {
    if (!link) return "That link moved: the page changed.";
    const { to } = link;
    if (to.kind !== "file") return "";
    if (to.outside) return `${link.target} points outside the workspace.`;
    if (!this.library.resolve(to.path)) return `Broken link: ${to.path} not found.`;
    if (this.library.isDoc(to.path, config)) {
      const doc = this.library.doc(to.path, config);
      if (!doc) return `${to.path} is too large to read here.`;
      const anchor = to.anchor.toLowerCase();
      const block = doc.headings.find((heading) => heading.slug === anchor)?.block;
      openDoc(session, config, to.path, block ?? 0);
      return link.problem === "" ? "" : `${link.problem}.`;
    }
    const result = await this.host.effect(occurrenceId, { kind: "workspace.open", path: to.path });
    return (result as { status?: unknown } | null)?.status === "requested"
      ? `Opened ${to.path} in the editor.`
      : `No editor is available in your client: ${to.path}`;
  }

  /** The tool: `docs.check`, read-only. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "docs.check") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const given = checkInput(input, config);
    const only = given.path === "" ? undefined : given.path.replace(/\/+$/u, "");
    const report = await this.runCheck(
      occurrenceId,
      given.external ? config : { ...config, checkExternal: false },
      only,
    );
    return toHostJson(check(report, given.limit));
  }
}
