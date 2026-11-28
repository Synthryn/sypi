import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { flagsError, type Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { IDLE } from "./declarations.ts";
import { unified } from "./diff.ts";
import { RegexError, type Host } from "./host.ts";
import { analyze, fromField, plural, toField, type Analysis } from "./lab.ts";
import { libraryOf } from "./library.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { literalOf, panelChildren, type PanelState } from "./panel.ts";
import { readSample, type Sample } from "./sample.ts";

interface Session {
  pattern: string;
  flags: string;
  /** The typed sample; a named file takes its place. */
  sample: string;
  file: string;
  replacement: string | undefined;
  picked: number | undefined;
  notice: string;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** The longest text `workspace.write` takes as a whole file. */
const WRITE_LIMIT = 24 * 1024;
const FIELD_BYTES = 4000;
/** `/pattern/flags` followed by sample text; the pattern may hold escaped slashes and classes. */
const LITERAL = /^\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+)\/([a-z]*)(?:\s+([\s\S]*))?$/u;

/** The /regex panel: per-session fields, the tree it draws and what its buttons and fields do. */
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

  private session(scope: PluginHostScope, config: Configuration): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        pattern: "",
        flags: config.defaultFlags,
        sample: "",
        file: "",
        replacement: undefined,
        picked: undefined,
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** The sample the session names: its file, read afresh, or the typed text. */
  private sampleOf(
    session: Session,
    config: Configuration,
  ): { text: string; file?: Sample; note: string } {
    if (session.file === "") return { text: session.sample, note: "" };
    try {
      const file = readSample(this.workspace, session.file, config.sampleBytes);
      const note = file.truncated
        ? `${file.label}: only the first ${file.text.length} of ${file.size} bytes are read (setting sampleBytes); the replace cannot be applied.`
        : `${file.label}: ${file.size} bytes.`;
      return { text: file.text, file, note };
    } catch (error) {
      if (!(error instanceof RegexError)) throw error;
      return { text: "", note: error.message };
    }
  }

  /** Whether the replace of this file can be written, and why not. */
  private applyProblem(file: Sample | undefined, analysis: Analysis | undefined): string {
    if (file === undefined)
      return "Put a file of the workspace in the file field: the replace is written to it.";
    if (analysis === undefined || analysis.error !== "") return "The pattern has to run first.";
    if (analysis.replaced === undefined) return "Write a replacement first.";
    if (analysis.replaced === file.text) return "The replacement changes nothing.";
    if (file.truncated) return `${file.label} is larger than the bytes read (setting sampleBytes).`;
    if (file.lossy)
      return `${file.label} is not valid UTF-8; writing it back would change other bytes.`;
    if (Buffer.byteLength(analysis.replaced) > WRITE_LIMIT)
      return `The result is over ${WRITE_LIMIT / 1024} KiB, which is the most one approved write holds.`;
    return "";
  }

  private async analysis(session: Session, config: Configuration, text: string) {
    return session.pattern === ""
      ? undefined
      : analyze({
          pattern: session.pattern,
          flags: session.flags,
          text,
          replacement: session.replacement,
          maxMatches: config.maxMatches,
          timeoutMs: config.timeoutMs,
          forceGlobal: config.forceGlobal,
        });
  }

  private async state(session: Session, config: Configuration): Promise<PanelState> {
    const sample = this.sampleOf(session, config);
    const analysis = await this.analysis(session, config, sample.text);
    const diff =
      analysis?.replaced === undefined
        ? ""
        : unified(sample.text, analysis.replaced, config.diffContext, config.diffChars);
    return {
      config,
      notice: session.notice,
      pattern: session.pattern,
      flags: session.flags,
      sample: sample.text,
      sampleField: session.file === "" ? toField(session.sample) : "",
      fileField: session.file,
      sampleNote: sample.note,
      replacement: session.replacement,
      analysis,
      library: libraryOf(config),
      picked: session.picked,
      applicable: this.applyProblem(sample.file, analysis) === "",
      diff,
      diffLabel: session.file === "" ? "sample" : session.file,
      drawn: this.drawn,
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
    const state = await this.state(session, config);
    const children = panelChildren(state);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const summary =
      state.analysis === undefined
        ? IDLE
        : state.analysis.error !== ""
          ? state.analysis.error
          : `${plural(state.analysis.matches.length, "match")} for ${literalOf(session.pattern, state.analysis.flags)}`;
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        session.notice === "" ? summary : session.notice,
        "Regex lab",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new RegexError(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Writes the replace into the file after the person approves the diff. */
  private async apply(
    occurrenceId: string,
    session: Session,
    config: Configuration,
  ): Promise<string> {
    const sample = this.sampleOf(session, config);
    const analysis = await this.analysis(session, config, sample.text);
    const problem = this.applyProblem(sample.file, analysis);
    if (problem !== "" || sample.file === undefined || analysis?.replaced === undefined)
      throw new RegexError(problem || "Nothing to apply.");
    const result = await this.host.effect(
      occurrenceId,
      {
        kind: "workspace.write",
        path: sample.file.path,
        expectedDigest: sample.file.digest,
        newText: analysis.replaced,
      },
      120_000,
    );
    if (result.status !== "completed")
      throw new RegexError(
        `The write was ${result.status}${result.reason ? ` (${result.reason})` : ""}; nothing was changed.`,
      );
    return `Wrote ${sample.file.label}: ${plural(analysis.matches.length, "replacement")}${analysis.truncated ? " or more" : ""}.`;
  }

  /** Puts a typed sample in the field, or says why it does not fit one. */
  private setSample(session: Session, typed: string) {
    if (Buffer.byteLength(toField(typed)) > FIELD_BYTES)
      throw new RegexError("That sample is too long for the field: put it in a workspace file.");
    session.sample = typed;
    session.file = "";
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope, config);
    let notice = "";
    const typed = value.kind === "input" ? value.text : "";
    try {
      if (value.kind === "input" && nodeId === "pattern") {
        session.pattern = typed;
        session.picked = undefined;
      } else if (value.kind === "input" && nodeId === "flags") {
        session.flags = typed.trim();
        session.picked = undefined;
      } else if (value.kind === "input" && nodeId === "sample")
        this.setSample(session, fromField(typed));
      else if (value.kind === "input" && nodeId === "file") session.file = typed.trim();
      else if (value.kind === "input" && nodeId === "replacement")
        session.replacement = typed === "" ? undefined : typed;
      else if (value.kind === "choice" && nodeId === "library") {
        const entry = libraryOf(config)[Number(value.optionId.slice(4))];
        if (entry === undefined) throw new RegexError("That pattern is no longer in the library.");
        session.pattern = entry.pattern;
        session.flags = entry.flags;
        session.picked = Number(value.optionId.slice(4));
        notice = `Loaded “${entry.name}”.`;
      } else if (value.kind === "press") {
        if (nodeId === "apply") notice = await this.apply(occurrenceId, session, config);
        else if (nodeId === "replace-empty") session.replacement = "";
        else if (nodeId !== "run") notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof RegexError)) throw error;
      notice = error.message;
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /**
   * `/regex`, `/regex <pattern>`, `/regex /pattern/flags <sample>`, `/regex file <path>`,
   * `/regex lib <name>` and `/regex apply`. The panel opens in every case, with what happened as its notice.
   */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope, config);
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    session.notice = "";
    try {
      const literal = LITERAL.exec(said);
      if (literal !== null) {
        const flags = literal[2] ?? "";
        const problem = flagsError(flags);
        if (problem !== undefined) throw new RegexError(problem);
        session.pattern = literal[1] ?? "";
        session.flags = flags === "" ? config.defaultFlags : flags;
        session.picked = undefined;
        if (literal[3] !== undefined && literal[3] !== "")
          this.setSample(session, fromField(literal[3]));
      } else if (word === "file") {
        if (rest === "") throw new RegexError("Use /regex file <path in the workspace>.");
        session.file = rest;
      } else if (word === "lib") {
        const library = libraryOf(config);
        const wanted = rest.toLowerCase();
        const at = library.findIndex((entry) => entry.name.toLowerCase() === wanted);
        const near =
          at >= 0 ? at : library.findIndex((entry) => entry.name.toLowerCase().includes(wanted));
        const entry = library[near];
        if (wanted === "" || entry === undefined)
          throw new RegexError(
            `No library pattern “${rest}”. Available: ${library.map((item) => item.name).join(", ") || "none"}.`,
          );
        session.pattern = entry.pattern;
        session.flags = entry.flags;
        session.picked = near;
        session.notice = `Loaded “${entry.name}”.`;
      } else if (word === "apply") session.notice = await this.apply(occurrenceId, session, config);
      else if (said !== "") {
        session.pattern = said;
        session.picked = undefined;
      }
    } catch (error) {
      if (!(error instanceof RegexError)) throw error;
      session.notice = error.message;
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || "shown";
  }
}
