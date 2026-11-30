import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { raise } from "./alert.ts";
import { loadChecklist } from "./checklist.ts";
import { panelDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { Publisher, type Registration } from "./publisher.ts";
import { inWindow, nextBeat, opening, settingsOf, type Settings } from "./settings.ts";
import { KEPT, TEXT_CHARS, type Entry, type Store } from "./store.ts";
import { fallbackText, panelChildren, PATH_BYTES, whenText } from "./view.ts";

type Params = PluginHostMethodMap["plugin.view.action"]["params"];
interface Session {
  notice: string;
  draft: string;
}
/** What the person-facing outcome of one check-in was. */
interface Finished {
  readonly entry: Entry;
  readonly message: string;
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const FILLER = /[\s.,!:;*_`"'~-]/gu;
const MODEL_MS = 120_000;

/** Quiet means the reply holds the sentinel and nothing but punctuation and markup besides it. */
export const isQuiet = (reply: string, sentinel: string): boolean =>
  reply.includes(sentinel) && reply.replaceAll(sentinel, "").replaceAll(FILLER, "") === "";

const prompt = (checklist: string, sentinel: string) =>
  `This is a scheduled heartbeat check-in, not a message from the user. Work through the checklist below, reading only what it needs. ` +
  `If nothing needs the user's attention, reply with exactly ${sentinel} and nothing else. ` +
  `Otherwise reply with a short note (a few lines) saying what needs attention and why.\n\nChecklist:\n${checklist}`;

/** The /heartbeat command and its panel: check-ins due on a schedule, run as read-only turns, quiet unless something needs the person. */
export class Heartbeat {
  private readonly sessions = new Map<string, Session>();
  private readonly publisher: Publisher;
  private running = false;
  constructor(
    private readonly host: Host,
    private readonly registrations: { readonly panel: Registration; readonly notice: Registration },
    private readonly store: Store,
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {
    this.publisher = new Publisher(host);
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { notice: "", draft: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private async settings(occurrenceId: string): Promise<Settings> {
    return settingsOf(await this.host.configuration(occurrenceId));
  }

  /** Brings a due time that no longer fits the settings (a shorter interval, other hours) into line. */
  private reconcile(settings: Settings): Promise<void> {
    return this.store.update((data) => {
      if (data.paused || data.next === null) return;
      const cap = nextBeat(settings, this.clock());
      data.next = opening(settings.window, Math.min(data.next, cap));
    });
  }

  private async draw(occurrenceId: string, scope: PluginHostScope, settings: Settings) {
    await this.reconcile(settings);
    const session = this.session(scope);
    const data = this.store.read();
    const checklist = loadChecklist(
      data.path || settings.checklistPath,
      this.workspace,
      this.store.dir,
    );
    const shown = {
      data,
      settings,
      now: this.clock(),
      notice: session.notice,
      draft: session.draft,
      checklist: checklist.line,
    };
    await this.publisher.publish(
      occurrenceId,
      scope,
      this.registrations.panel,
      panelDelivery(this.host.instance, scope, panelChildren(shown), fallbackText(shown)),
    );
  }

  private async submit(occurrenceId: string, text: string): Promise<string> {
    const answer = await this.host.effect(
      occurrenceId,
      { kind: "model.submit", text, admission: "read-only" },
      MODEL_MS,
    );
    if (answer.status !== "completed")
      throw new Error(`${answer.status}${answer.reason ? ` (${answer.reason})` : ""}`);
    const { value } = answer;
    return value !== null &&
      typeof value === "object" &&
      "text" in value &&
      typeof value.text === "string"
      ? value.text
      : "";
  }

  /** One check-in: what it found, and the message to raise when that needs the person. */
  private async check(
    occurrenceId: string,
    settings: Settings,
    manual: boolean,
  ): Promise<Finished> {
    const at = this.clock();
    const make = (outcome: Entry["outcome"], text: string, message = ""): Finished => ({
      entry: { at, outcome, text: clip(text, TEXT_CHARS), manual },
      message,
    });
    if (!manual && !inWindow(settings.window, at))
      return make("skipped", "Outside the active hours.");
    const data = this.store.read();
    const checklist = loadChecklist(
      data.path || settings.checklistPath,
      this.workspace,
      this.store.dir,
    );
    if (checklist.text === "") return make("skipped", checklist.line);
    try {
      // A turn that waits for an approval nobody is there to give ends at the deadline and is reported.
      const reply = (
        await this.submit(occurrenceId, prompt(checklist.text, settings.quiet))
      ).trim();
      if (isQuiet(reply, settings.quiet)) return make("quiet", "");
      return make("alert", reply, reply === "" ? "The check-in returned no answer." : reply);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return make("failed", why, `The check-in could not finish: ${why}`);
    }
  }

  /** Runs one check-in, tells the person when it needs them, records it and moves the next due time. */
  private async beat(
    occurrenceId: string,
    scope: PluginHostScope,
    settings: Settings,
    manual: boolean,
  ): Promise<string> {
    if (this.running) return "A check-in is already running.";
    this.running = true;
    try {
      const { entry, message } = await this.check(occurrenceId, settings, manual);
      let recorded = entry;
      if (message !== "") {
        const problems = await raise(
          this.host,
          this.publisher,
          this.registrations.notice,
          occurrenceId,
          scope,
          settings,
          message,
        );
        if (problems.length > 0)
          recorded = { ...entry, text: clip(`${entry.text} (${problems.join("; ")})`, TEXT_CHARS) };
      }
      await this.store.update((data) => {
        data.history.unshift(recorded);
        data.history.length = Math.min(data.history.length, KEPT);
        if (!data.paused) data.next = nextBeat(settings, this.clock());
      });
      const verdict = {
        quiet: "Quiet: nothing needs attention.",
        alert: `Needs attention: ${clip(recorded.text, 200)}`,
        failed: `Failed: ${clip(recorded.text, 200)}`,
        skipped: `Skipped: ${clip(recorded.text, 200)}`,
      };
      return verdict[recorded.outcome];
    } finally {
      this.running = false;
    }
  }

  private async pause(): Promise<string> {
    await this.store.update((data) => {
      data.paused = true;
      data.next = null;
    });
    return "Paused.";
  }

  private async resume(settings: Settings): Promise<string> {
    const next = await this.store.update((data) => {
      data.started = true;
      data.paused = false;
      data.next = nextBeat(settings, this.clock());
      return data.next;
    });
    return `Started: first check-in ${whenText(next, this.clock())}.`;
  }

  private async setPath(path: string): Promise<string> {
    const typed = path.trim();
    if (Buffer.byteLength(typed) > PATH_BYTES) return "That path is too long.";
    await this.store.update((data) => void (data.path = typed));
    return typed === ""
      ? "Using the checklist file from the settings."
      : `Checklist file: ${typed}.`;
  }

  /**
   * `/heartbeat`: with nothing the panel; `now` runs a check-in; `pause`, `resume` (or `start`); `path <file>`.
   * `beat` is what the wake runs: a check-in when one is due, otherwise only the panel and its next wake.
   */
  async invoke(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const session = this.session(scope);
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    const settings = await this.settings(occurrenceId);
    switch (word.toLowerCase()) {
      case "now":
        session.notice = await this.beat(occurrenceId, scope, settings, true);
        break;
      case "beat": {
        const { paused, next } = this.store.read();
        session.notice =
          paused || next === null || next > this.clock()
            ? ""
            : await this.beat(occurrenceId, scope, settings, false);
        break;
      }
      case "pause":
        session.notice = await this.pause();
        break;
      case "resume":
      case "start":
        session.notice = await this.resume(settings);
        break;
      case "path":
        session.notice = await this.setPath(rest);
        break;
      default:
        session.notice = "";
    }
    await this.draw(occurrenceId, scope, settings);
    return clip(session.notice || this.summary(), 256);
  }

  private summary(): string {
    const { next, paused } = this.store.read();
    return paused || next === null ? "paused" : `next ${whenText(next, this.clock())}`;
  }

  /** A press or the typed path in the panel; a check-in cannot start here (a view may not submit turns). */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const session = this.session(scope);
    const settings = await this.settings(occurrenceId);
    if (value.kind === "input" && nodeId === "path") {
      session.draft = value.text;
      session.notice = "";
    } else if (value.kind === "press") {
      if (nodeId === "pause") session.notice = await this.pause();
      else if (nodeId === "resume") session.notice = await this.resume(settings);
      else if (nodeId === "savepath") {
        session.notice = await this.setPath(session.draft);
        session.draft = "";
      } else if (nodeId === "refresh") session.notice = "";
      else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else session.notice = "That action is no longer available.";
    } else session.notice = "That action is no longer available.";
    await this.draw(occurrenceId, scope, settings);
    return clip(session.notice || "ok", 256);
  }
}
