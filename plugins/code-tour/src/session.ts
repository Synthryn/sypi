import { join } from "node:path";
import {
  type PluginHostMethodMap,
  type PluginHostScope,
  isRecord,
  plural,
} from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { IDLE } from "./declarations.ts";
import { panelDelivery } from "./delivery.ts";
import { TourError, type Host } from "./host.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import {
  FIELD_BYTES,
  panelChildren,
  rangeOf,
  summaryOf,
  type Form,
  type PanelState,
} from "./panel.ts";
import {
  checkStep,
  digestOf,
  encode,
  idOf,
  listTours,
  loadTour,
  parseStep,
  WRITE_LIMIT,
  type Step,
  type Tour,
} from "./tour.ts";

interface Session {
  mode: PanelState["mode"];
  id: string;
  tour: Tour | undefined;
  index: number;
  stale: string[];
  ask: string;
  form: Form;
  notice: string;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** Where `/tour-code record` puts steps while no tour is open. */
const RECORDED = "recorded";
/** The longest a node id may be, in bytes. */
const MAX_ID = 250;

/** `file`, `file:12` or `file:12-30`. */
const LOCATION = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/u;

/** The step a `file:lines` text names, with its title; throws a TourError when it does not parse. */
function stepOf(location: string, title: string, note: string): Step {
  const found = LOCATION.exec(location.trim());
  if (found === null) throw new TourError("Name a file and lines, like src/app.ts:10-24.");
  const line = found[2] === undefined ? 1 : Number(found[2]);
  const endLine = found[3] === undefined ? line : Number(found[3]);
  const file = (found[1] ?? "").trim();
  return parseStep(
    { file, line, endLine, title: title.trim() || `${file}:${rangeOf(line, endLine)}`, note },
    0,
  );
}

/** The message that asks the agent for a tour, as a `client:insert:` node id; empty when it cannot fit. */
function askNodeId(topic: string): string {
  for (let keep = topic.length; keep >= 1; keep = Math.floor(keep * 0.8) || 0) {
    const id = `client:insert:Read the code and draft a guided code tour about: ${topic.slice(0, keep)}. Call code_tour_write with 5-10 steps: real files, exact line ranges, short titles, markdown notes.`;
    if (Buffer.byteLength(id) <= MAX_ID) return id;
  }
  return "";
}

/** Saves a tour file through an approved `workspace.write`; `replace` allows overwriting one that exists. */
export async function saveTour(
  host: Host,
  occurrenceId: string,
  workspace: string,
  config: Configuration,
  id: string,
  tour: Tour,
  replace: boolean,
): Promise<string> {
  const body = encode(tour);
  if (Buffer.byteLength(body) > WRITE_LIMIT)
    throw new TourError(
      `The tour is over ${WRITE_LIMIT / 1024} KiB, which is the most one approved write holds: use fewer or shorter steps.`,
    );
  const digest = digestOf(workspace, config.toursFolder, id);
  if (digest !== null && !replace)
    throw new TourError(`${config.toursFolder}/${id}.json already exists.`);
  const label = `${config.toursFolder}/${id}.json`;
  const result = await host.effect(
    occurrenceId,
    {
      kind: "workspace.write",
      path: join(workspace, label),
      expectedDigest: digest,
      newText: body,
    },
    120_000,
  );
  if (result.status !== "completed")
    throw new TourError(
      `The write was ${result.status}${result.reason ? ` (${result.reason})` : ""}; nothing was changed.`,
    );
  return label;
}

/** The /tour-code panel: per-session state, the tree it draws and what its buttons and fields do. */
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
      found = {
        mode: "list",
        id: "",
        tour: undefined,
        index: 0,
        stale: [],
        ask: "",
        form: { file: "", title: "", note: "" },
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** Opens a tour by file stem and checks every step against the code. */
  private load(session: Session, config: Configuration, id: string) {
    const { tour } = loadTour(this.workspace, config.toursFolder, id);
    session.id = id;
    session.tour = tour;
    session.index = Math.min(session.index, tour.steps.length - 1);
    this.recheck(session);
    session.mode = "play";
    return tour;
  }

  private recheck(session: Session) {
    session.stale = (session.tour?.steps ?? []).map(
      (step) => checkStep(this.workspace, step).stale,
    );
  }

  /** The tour a name or a unique part of a name or title picks. */
  private find(config: Configuration, name: string): string {
    const list = listTours(this.workspace, config.toursFolder).filter((item) => item.tour);
    const wanted = name.toLowerCase();
    const slug = idOf(name) || wanted;
    const exact = list.find((item) => item.id === slug);
    const near = list.filter(
      (item) => item.id.includes(slug) || item.tour?.title.toLowerCase().includes(wanted) === true,
    );
    const picked = exact ?? (near.length === 1 ? near[0] : undefined);
    if (picked === undefined)
      throw new TourError(
        near.length > 1
          ? `Several tours match “${name}”: ${near.map((item) => item.id).join(", ")}.`
          : `No tour “${name}”. Available: ${list.map((item) => item.id).join(", ") || "none"}.`,
      );
    return picked.id;
  }

  private state(session: Session, config: Configuration): PanelState {
    const step = session.tour?.steps[session.index];
    return {
      config,
      drawn: this.drawn,
      notice: session.notice,
      mode: session.mode,
      list: session.mode === "list" ? listTours(this.workspace, config.toursFolder) : [],
      ask: session.ask,
      id: session.id,
      tour: session.tour,
      index: session.index,
      stale: session.stale,
      // The step on screen is read again every time: the file may have changed since.
      current: session.mode === "play" && step ? checkStep(this.workspace, step) : undefined,
      form: session.form,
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
    const state = this.state(session, config);
    // A stale mark of the step on screen follows the file as it is now.
    if (state.current !== undefined && state.tour !== undefined)
      session.stale[session.index] = state.current.stale;
    const children = panelChildren({ ...state, stale: session.stale });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const summary = summaryOf(state);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        session.notice === "" ? summary : session.notice,
        session.mode === "play" && session.tour ? session.tour.title : "Code tour",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new TourError(`presentation.publish: ${result.status}`);
    const revision = isRecord(result.value) ? result.value["revision"] : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Adds a step to the open tour (or to the recorded one), writes the file and shows the step. */
  private async record(
    occurrenceId: string,
    session: Session,
    config: Configuration,
    step: Step,
  ): Promise<string> {
    const problem = checkStep(this.workspace, step).stale;
    if (problem !== "") throw new TourError(problem);
    let id = session.id;
    let tour = session.tour;
    if (tour === undefined) {
      id = RECORDED;
      try {
        tour = loadTour(this.workspace, config.toursFolder, id).tour;
      } catch (error) {
        if (digestOf(this.workspace, config.toursFolder, id) !== null) throw error;
        tour = { title: "Recorded tour", description: "", steps: [] };
      }
    }
    const next: Tour = { ...tour, steps: [...tour.steps, step] };
    const label = await saveTour(this.host, occurrenceId, this.workspace, config, id, next, true);
    session.id = id;
    session.tour = next;
    session.index = next.steps.length - 1;
    session.form = { file: "", title: "", note: "" };
    this.recheck(session);
    session.mode = "play";
    return `Added step ${next.steps.length} to ${label}.`;
  }

  private move(session: Session, to: number) {
    const count = session.tour?.steps.length ?? 0;
    session.index = Math.max(0, Math.min(count - 1, to));
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    let notice = "";
    try {
      if (value.kind === "input") {
        if (Buffer.byteLength(value.text) > FIELD_BYTES)
          throw new TourError("That text is too long.");
        if (nodeId === "rec-file") session.form.file = value.text;
        else if (nodeId === "rec-title") session.form.title = value.text;
        else if (nodeId === "rec-note") session.form.note = value.text;
        else notice = "That action is no longer available.";
      } else if (value.kind === "choice" && nodeId === "tour") {
        const id = value.optionId.slice(5);
        session.index = 0;
        this.load(session, config, id);
      } else if (value.kind === "choice" && nodeId === "goto") {
        this.move(session, Number(value.optionId.slice(5)));
      } else if (value.kind === "press") {
        if (nodeId === "next") this.move(session, session.index + 1);
        else if (nodeId === "back") this.move(session, session.index - 1);
        else if (nodeId === "list" || nodeId === "done") {
          session.mode = "list";
          session.tour = undefined;
          session.id = "";
        } else if (nodeId === "run") {
          if (session.tour !== undefined) this.load(session, config, session.id);
        } else if (nodeId === "open") notice = await this.openStep(occurrenceId, session);
        else if (nodeId === "record") session.mode = "record";
        else if (nodeId === "rec-cancel") session.mode = session.tour ? "play" : "list";
        else if (nodeId === "rec-add")
          notice = await this.record(
            occurrenceId,
            session,
            config,
            stepOf(session.form.file, session.form.title, session.form.note),
          );
        else if (nodeId.startsWith("client:"))
          notice =
            "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
        else notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof TourError)) throw error;
      notice = error.message;
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /** Asks the client to show the step's file in the editor pane, at the first highlighted line. */
  private async openStep(occurrenceId: string, session: Session): Promise<string> {
    const step = session.tour?.steps[session.index];
    if (step === undefined) return "";
    const result = await this.host.effect(occurrenceId, {
      kind: "workspace.open",
      path: step.file,
      line: step.line,
    });
    return isRecord(result.value) && result.value["status"] === "requested"
      ? `Opened ${step.file}:${step.line} in the editor.`
      : `No editor is available in your client: ${step.file}:${step.line}`;
  }

  /**
   * `/tour-code`, `<name>`, `list`, `next`, `back`, `step <n>`, `new <topic>` and
   * `record [<file>:<lines> [title]]`. The panel opens in every case, with what happened as its notice.
   */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    session.notice = "";
    session.ask = "";
    try {
      if (said === "" || word === "list") {
        session.mode = "list";
        session.tour = undefined;
        session.id = "";
      } else if (word === "new") {
        if (rest === "") throw new TourError("Use /tour-code new <topic to walk through>.");
        session.mode = "list";
        session.tour = undefined;
        session.id = "";
        session.ask = askNodeId(rest);
        session.notice = `Press “Ask the agent to draft it”, then send the message: the agent reads the code and saves the tour in ${config.toursFolder}.`;
      } else if (word === "record") {
        if (rest !== "") {
          const [location = "", ...title] = rest.split(/\s+/u);
          session.notice = await this.record(
            occurrenceId,
            session,
            config,
            stepOf(location, title.join(" "), ""),
          );
        } else session.mode = "record";
      } else if (word === "next" || word === "back" || word === "step") {
        if (session.tour === undefined)
          throw new TourError("Open a tour first: /tour-code <name>.");
        const to =
          word === "next"
            ? session.index + 1
            : word === "back"
              ? session.index - 1
              : Number(rest) - 1;
        if (!Number.isInteger(to)) throw new TourError("Use /tour-code step <number>.");
        this.move(session, to);
        session.mode = "play";
      } else {
        session.index = 0;
        const tour = this.load(session, config, this.find(config, said));
        const stale = session.stale.filter((reason) => reason !== "").length;
        if (stale > 0)
          session.notice = `${plural(stale, "step")} of ${tour.title} no longer match the code.`;
      }
    } catch (error) {
      if (!(error instanceof TourError)) throw error;
      session.notice = error.message;
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || (session.mode === "list" ? IDLE : "shown");
  }
}
