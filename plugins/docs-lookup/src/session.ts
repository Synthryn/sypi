import {
  type PluginHostMethodMap,
  type PluginHostScope,
  clip,
  isRecord,
} from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { IDLE } from "./declarations.ts";
import { panelDelivery } from "./delivery.ts";
import { DocsError, type Host } from "./host.ts";
import type { Library, Loaded } from "./library.ts";
import type { Dep, Ecosystem } from "./manifests.ts";
import { panelChildren, type Open, type PanelState } from "./panel.ts";
import { search, type Hit } from "./sections.ts";

interface Session {
  notice: string;
  filter: string;
  /** The dependencies the choice lists, in order. */
  order: Dep[];
  pick: number | null;
  loaded: Loaded | undefined;
  query: string;
  hits: Hit[];
  hit: number | null;
  selected: number | null;
  /** The first line of the section shown. */
  line: number;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];
/** Characters of a section the panel draws at most: a frame holds 64 KiB. */
const SHOWN_CHARS = 8000;
const ORIGIN_TONE = { local: "success", registry: "info", cache: "neutral" } as const;

/** The /docs panel: per-session state, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly library: Library,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        notice: "",
        filter: "",
        order: [],
        pick: null,
        loaded: undefined,
        query: "",
        hits: [],
        hit: null,
        selected: null,
        line: 0,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private openState(session: Session, config: Configuration): Open | undefined {
    const loaded = session.loaded;
    if (!loaded) return undefined;
    const section = session.selected === null ? undefined : loaded.sections[session.selected];
    const lines = section?.text.split("\n") ?? [];
    const shown = lines.slice(session.line, session.line + config.panelLines).join("\n");
    return {
      title: `${loaded.target.name}${loaded.version === "" ? "" : ` ${loaded.version}`}`,
      badges: [
        { label: loaded.target.ecosystem, tone: "info" },
        { label: loaded.version === "" ? "newest" : loaded.version, tone: "neutral" },
        { label: loaded.origin, tone: ORIGIN_TONE[loaded.origin] },
        ...(loaded.docs.some((doc) => doc.truncated)
          ? [{ label: "cut at response cap", tone: "warning" as const }]
          : []),
      ],
      query: session.query,
      hits: session.hits.slice(0, config.searchResults).map((hit) => ({
        label: clip(hit.section.title, 60),
        row: [clip(hit.section.id, 60), clip(hit.snippet, 200)],
      })),
      sections: loaded.sections
        .slice(0, config.sectionsShown)
        .map((s) => ({ label: clip(`${s.title} · ${s.doc.label}`, 70) })),
      selected: session.selected,
      hit: session.hit,
      section:
        section === undefined
          ? undefined
          : {
              title: clip(section.title, 80),
              language: section.doc.language,
              text: shown.length > SHOWN_CHARS ? shown.slice(0, SHOWN_CHARS) : shown,
              more: session.line + config.panelLines < lines.length,
              less: session.line > 0,
              origin: section.doc.origin,
              ask: `Use docs.read on ${loaded.target.name} section ${section.id}: `,
            },
    };
  }

  private state(session: Session, config: Configuration): PanelState {
    const filter = session.filter.toLowerCase();
    const all = this.library
      .dependencies(config)
      .filter((dep) => dep.name.toLowerCase().includes(filter));
    session.order = all.slice(0, config.depsShown);
    return {
      notice: session.notice,
      filter: session.filter,
      total: all.length,
      deps: session.order.map((dep) => {
        const target = this.library.describe(dep);
        const where = target.installed?.dir === undefined ? "registry" : "local";
        return {
          label: clip(
            `${dep.name}  ${dep.ecosystem} ${target.version || dep.range}  · ${where}`,
            80,
          ),
        };
      }),
      pick: session.pick,
      open: this.openState(session, config),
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
          "Documentation",
        ),
      },
      5000,
    );
    if (result.status !== "completed")
      throw new DocsError(`presentation.publish: ${result.status}`);
    const revision = isRecord(result.value) ? result.value["revision"] : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  private async load(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    name: string,
    ecosystem: Ecosystem | undefined,
    refresh: boolean,
  ) {
    session.loaded = await this.library.load(occurrenceId, config, { name, ecosystem, refresh });
    session.query = "";
    session.hits = [];
    session.hit = null;
    session.selected = session.loaded.sections.length > 0 ? 0 : null;
    session.line = 0;
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    let notice = "";
    const typed = value.kind === "input" ? value.text.trim() : "";
    const loaded = session.loaded;
    try {
      if (value.kind === "input" && nodeId === "open" && typed !== "") {
        session.pick = null;
        await this.load(occurrenceId, config, session, typed, undefined, false);
      } else if (value.kind === "input" && nodeId === "filter") {
        session.filter = typed;
        session.pick = null;
      } else if (value.kind === "choice" && nodeId === "pick") {
        const at = Number(value.optionId.slice(1));
        const dep = session.order[at];
        if (!dep) throw new DocsError("That dependency is no longer listed.");
        session.pick = at;
        await this.load(occurrenceId, config, session, dep.name, dep.ecosystem, false);
      } else if (value.kind === "input" && nodeId === "query" && loaded) {
        session.query = typed;
        session.hits = search(loaded.sections, typed, config.snippetChars);
        session.hit = session.hits.length > 0 ? 0 : null;
        const first = session.hits[0];
        if (first) {
          session.selected = loaded.sections.indexOf(first.section);
          session.line = 0;
        }
      } else if (value.kind === "choice" && nodeId === "hit" && loaded) {
        session.hit = Number(value.optionId.slice(1));
        const hit = session.hits[session.hit];
        session.selected = hit ? loaded.sections.indexOf(hit.section) : session.selected;
        session.line = 0;
      } else if (value.kind === "choice" && nodeId === "section" && loaded) {
        session.selected = Number(value.optionId.slice(1));
        session.hit = null;
        session.line = 0;
      } else if (value.kind === "press") {
        if (nodeId === "more") session.line += config.panelLines;
        else if (nodeId === "less") session.line = Math.max(0, session.line - config.panelLines);
        else if (nodeId === "close") session.loaded = undefined;
        else if (nodeId === "reload" && loaded)
          await this.load(
            occurrenceId,
            config,
            session,
            loaded.target.name,
            loaded.target.ecosystem,
            true,
          );
        else if (nodeId.startsWith("client:"))
          notice =
            "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
        else if (nodeId !== "refresh") notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      notice = error instanceof Error ? error.message : String(error);
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /** `/docs` or `/docs <package>`. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const wanted = argument.trim();
    try {
      if (wanted !== "") await this.load(occurrenceId, config, session, wanted, undefined, false);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || "shown";
  }
}
