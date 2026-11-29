import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { check, loadResources, plural, summaryOf, type Checked } from "./check.ts";
import type { Configuration } from "./config.ts";
import { panelDelivery } from "./delivery.ts";
import { IDLE } from "./declarations.ts";
import { ProseError, type Host } from "./host.ts";
import { applyEdits, type Edit } from "./lint.ts";
import { interactionsOf, type Drawn } from "./nodes.ts";
import { FIELD_BYTES, fixId, panelChildren, type PanelState } from "./panel.ts";
import type { Recorder } from "./recorder.ts";
import { readSample, type Sample } from "./sample.ts";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

type Source = { kind: "file"; path: string } | { kind: "text"; label: string; text: string };
interface Session {
  source: Source | undefined;
  file: string;
  typed: string;
  notice: string;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** The longest text `workspace.write` takes as a whole file. */
const WRITE_LIMIT = 24 * 1024;

interface Loaded {
  /** Undefined when a named file cannot be read. */
  readonly text: string | undefined;
  readonly label: string;
  readonly note: string;
  readonly file?: Sample;
}

/** The /prose panel: per-session source, the tree it draws and what its buttons and fields do. */
export class Panel {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly drawn: Drawn,
    private readonly recorder: Recorder,
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { source: undefined, file: "", typed: "", notice: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** The text the session names, a file read afresh. */
  private load(session: Session, config: Configuration): Loaded | undefined {
    const { source } = session;
    if (source === undefined) return undefined;
    if (source.kind === "text")
      return {
        text: source.text,
        label: source.label,
        note: `${source.label}: ${plural(Buffer.byteLength(source.text), "byte")}.`,
      };
    try {
      const file = readSample(this.workspace, source.path, config.sampleBytes);
      const note = file.truncated
        ? `${file.label}: only the first ${file.text.length} of ${file.size} bytes are read (setting sampleBytes); nothing can be applied.`
        : `${file.label}: ${plural(file.size, "byte")}.`;
      return { text: file.text, label: file.label, note, file };
    } catch (error) {
      if (!(error instanceof ProseError)) throw error;
      return { text: undefined, label: source.path, note: error.message };
    }
  }

  private applyProblem(loaded: Loaded | undefined): string {
    if (loaded?.file === undefined)
      return "Suggestions can be applied to a workspace file; name one in the file field. This text is only checked.";
    if (loaded.file.truncated)
      return `${loaded.label} is larger than the bytes read (setting sampleBytes).`;
    if (loaded.file.lossy)
      return `${loaded.label} is not valid UTF-8; writing it back would change other bytes.`;
    return "";
  }

  private run(loaded: Loaded | undefined, config: Configuration): Checked | undefined {
    return loaded?.text === undefined
      ? undefined
      : check(loaded.text, loaded.label, config, loadResources(this.workspace, config));
  }

  private state(session: Session, config: Configuration): PanelState {
    const loaded = this.load(session, config);
    return {
      config,
      notice: session.notice,
      sourceNote: loaded?.note ?? "",
      checked: this.run(loaded, config),
      fileField: session.file,
      textField:
        session.source?.kind === "text" ? session.source.text.slice(0, FIELD_BYTES) : session.typed,
      applyProblem: this.applyProblem(loaded),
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
    const session = this.session(scope);
    const state = this.state(session, config);
    const children = panelChildren(state);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const summary = state.checked === undefined ? IDLE : summaryOf(state.checked);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery: panelDelivery(
        this.host.instance,
        scope,
        children,
        session.notice === "" ? summary : session.notice,
        "Prose check",
        interactionsOf(children),
      ),
    });
    if (result.status !== "completed")
      throw new ProseError(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Writes the chosen edits into the file after the person approves the diff. */
  private async apply(
    occurrenceId: string,
    session: Session,
    config: Configuration,
    pick: (checked: Checked) => Edit[],
  ): Promise<string> {
    const loaded = this.load(session, config);
    const problem = this.applyProblem(loaded);
    if (problem !== "" || loaded?.file === undefined || loaded.text === undefined)
      throw new ProseError(problem);
    const checked = check(loaded.text, loaded.label, config, loadResources(this.workspace, config));
    const edits = pick(checked);
    if (edits.length === 0)
      throw new ProseError(
        "The text changed since the panel was drawn; nothing to apply. Check again.",
      );
    const { text, applied } = applyEdits(loaded.text, edits);
    if (text === loaded.text) throw new ProseError("The suggestions change nothing.");
    if (Buffer.byteLength(text) > WRITE_LIMIT)
      throw new ProseError(
        `The result is over ${WRITE_LIMIT / 1024} KiB, which is the most one approved write holds.`,
      );
    const result = await this.host.effect(
      occurrenceId,
      {
        kind: "workspace.write",
        path: loaded.file.path,
        expectedDigest: loaded.file.digest,
        newText: text,
      },
      120_000,
    );
    if (result.status !== "completed")
      throw new ProseError(
        `The write was ${result.status}${result.reason ? ` (${result.reason})` : ""}; nothing was changed.`,
      );
    return `Wrote ${loaded.label}: ${plural(applied, "suggestion")} applied.`;
  }

  /** Puts a pasted passage in the session, or says why it does not fit. */
  private setText(session: Session, typed: string, label = "Pasted text") {
    if (Buffer.byteLength(typed) > FIELD_BYTES * 4)
      throw new ProseError("That text is too long for the field: put it in a workspace file.");
    session.source = typed.trim() === "" ? undefined : { kind: "text", label, text: typed };
    session.typed = typed;
    session.file = "";
  }

  /** A press, a typed field or a choice in the panel. */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    let notice = "";
    try {
      if (value.kind === "input" && nodeId === "file") {
        session.file = value.text.trim();
        session.source = session.file === "" ? undefined : { kind: "file", path: session.file };
        session.typed = "";
      } else if (value.kind === "input" && nodeId === "text") this.setText(session, value.text);
      else if (value.kind === "choice" && nodeId === "fix") {
        const id = value.optionId;
        notice = await this.apply(occurrenceId, session, config, (checked) =>
          checked.findings.flatMap((f) =>
            f.edit !== undefined && fixId(f.rule, f.offset) === id ? [f.edit] : [],
          ),
        );
      } else if (value.kind === "press") {
        if (nodeId === "apply-all")
          notice = await this.apply(occurrenceId, session, config, (checked) =>
            checked.findings.flatMap((f) => (f.edit === undefined ? [] : [f.edit])),
          );
        else if (nodeId !== "run") notice = "That action is no longer available.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof ProseError)) throw error;
      notice = error.message;
    }
    session.notice = notice;
    await this.publish(occurrenceId, scope, config);
    return notice.slice(0, 256) || "ok";
  }

  /**
   * `/prose` (the last reply), `/prose last`, `/prose file <path>`, `/prose <path>` of a workspace file
   * or `/prose <text>` for a passage. The panel opens in every case, with what happened as its notice.
   */
  async open(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    session.notice = "";
    try {
      if (said === "" || (word === "last" && rest === "")) {
        const reply = this.recorder.last(scope.sessionId);
        if (reply === undefined)
          throw new ProseError(
            "No assistant reply has been seen in this session yet. Use /prose file <path> or /prose <text>.",
          );
        this.setText(session, reply, "Last reply");
      } else if (word === "file") {
        if (rest === "") throw new ProseError("Use /prose file <path in the workspace>.");
        session.source = { kind: "file", path: rest };
        session.file = rest;
        session.typed = "";
      } else if (word === "text") this.setText(session, rest);
      else if (!/\s/u.test(said) && existsSync(resolve(this.workspace, said))) {
        session.source = { kind: "file", path: said };
        session.file = said;
        session.typed = "";
      } else this.setText(session, said, "Selection");
    } catch (error) {
      if (!(error instanceof ProseError)) throw error;
      session.notice = error.message;
    }
    await this.publish(occurrenceId, scope, config);
    return session.notice || "shown";
  }
}
