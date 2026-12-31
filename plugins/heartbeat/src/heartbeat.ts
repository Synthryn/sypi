import {
  addSpend,
  clip,
  NO_SPEND,
  overBudget,
  spendText,
  type PluginHostMethodMap,
  type PluginHostScope,
  TurnError,
} from "@synthryn/sypi/sdk/host";
import { raise } from "./alert.ts";
import { loadChecklist } from "./checklist.ts";
import { panelDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { Publisher, type Registration } from "./publisher.ts";
import { inWindow, nextBeat, opening, settingsOf, type Settings } from "./settings.ts";
import {
  KEPT,
  LIFE_MS,
  MAX_FAILURES,
  TEXT_CHARS,
  type Data,
  type Entry,
  type Store,
} from "./store.ts";
import { approvalChildren, fallbackText, panelChildren, PATH_BYTES, whenText } from "./view.ts";

type Params = PluginHostMethodMap["plugin.view.action"]["params"];
interface Session {
  notice: string;
  draft: string;
  /** The panel shows the checklist that waits for approval, whole, instead of the schedule. */
  approving: boolean;
}
interface Finished {
  readonly entry: Entry;
  readonly message: string;
  readonly usage?: unknown;
}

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
      found = { notice: "", draft: "", approving: false };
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

  private checklist(data: Data, settings: Settings) {
    return loadChecklist(
      data.path || settings.checklistPath,
      this.workspace,
      this.store.dir,
      data.approved,
    );
  }

  private async draw(occurrenceId: string, scope: PluginHostScope, settings: Settings) {
    await this.reconcile(settings);
    const session = this.session(scope);
    const data = this.store.read();
    const checklist = this.checklist(data, settings);
    const shown = {
      data,
      settings,
      now: this.clock(),
      notice: session.notice,
      draft: session.draft,
      checklist: checklist.line,
      pending: checklist.pending,
    };
    const { pending } = checklist;
    const children =
      session.approving && pending !== undefined
        ? approvalChildren(shown, pending)
        : panelChildren(shown);
    await this.publisher.publish(
      occurrenceId,
      scope,
      this.registrations.panel,
      panelDelivery(this.host.instance, scope, children, fallbackText(shown)),
    );
  }

  private async submit(
    occurrenceId: string,
    text: string,
  ): Promise<{ readonly reply: string; readonly usage: unknown }> {
    const answer = await this.host.effect(
      occurrenceId,
      { kind: "model.submit", text, admission: "read-only" },
      MODEL_MS,
    );
    if (answer.status !== "completed") throw new TurnError(answer);
    const { value } = answer;
    const reply =
      value !== null &&
      typeof value === "object" &&
      "text" in value &&
      typeof value["text"] === "string"
        ? value["text"]
        : "";
    return { reply, usage: value };
  }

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
    const checklist = this.checklist(data, settings);
    // Asked once per version of the file; the panel keeps showing it until approved.
    if (checklist.pending !== undefined && checklist.pending.hash !== data.offered) {
      const { hash } = checklist.pending;
      await this.store.update((saved) => void (saved.offered = hash));
      return make("skipped", checklist.line, checklist.line);
    }
    if (checklist.text === "") return make("skipped", checklist.line);
    // Only check-ins cut off by a stop get here with this count: `beat` pauses on it.
    if (!manual && data.failures >= MAX_FAILURES)
      return make("skipped", "Too many check-ins in a row did not finish.");
    // Counted as failed until it answers, so a check-in that takes the process down is not free.
    await this.store.update((saved) => {
      saved.failures += 1;
      if (!saved.paused) saved.next = nextBeat(settings, this.clock());
    });
    try {
      // A turn that waits for an approval nobody is there to give ends at the deadline and is reported.
      const answer = await this.submit(occurrenceId, prompt(checklist.text, settings.quiet));
      const reply = answer.reply.trim();
      const { usage } = answer;
      if (isQuiet(reply, settings.quiet)) return { ...make("quiet", ""), usage };
      return {
        ...make("alert", reply, reply === "" ? "The check-in returned no answer." : reply),
        usage,
      };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { ...make("failed", why, `The check-in could not finish: ${why}`), usage: error };
    }
  }

  private async beat(
    occurrenceId: string,
    scope: PluginHostScope,
    settings: Settings,
    manual: boolean,
  ): Promise<string> {
    if (this.running) return "A check-in is already running.";
    this.running = true;
    try {
      const { entry, message, usage } = await this.check(occurrenceId, settings, manual);
      let recorded = entry;
      // Saved before anyone is told: a stop while the alert is sent must not lose what was used.
      const { why, spend } = await this.store.update((data) => {
        data.history.unshift(entry);
        data.history.length = Math.min(data.history.length, KEPT);
        data.spend = addSpend(data.spend, usage);
        // A failed one is already counted, unless a resume meanwhile cleared the count.
        if (entry.outcome === "failed") data.failures = Math.max(data.failures, 1);
        else if (entry.outcome !== "skipped") data.failures = 0;
        const stopped = data.paused
          ? undefined
          : data.failures >= MAX_FAILURES
            ? `${data.failures} check-ins failed in a row`
            : overBudget(data.spend, settings) === undefined
              ? undefined
              : `check-ins ${overBudget(data.spend, settings)}`;
        if (stopped !== undefined) data.paused = true;
        data.next = data.paused ? null : nextBeat(settings, this.clock());
        return { why: stopped, spend: data.spend };
      });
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
        if (problems.length > 0) {
          const amended = {
            ...entry,
            text: clip(`${entry.text} (${problems.join("; ")})`, TEXT_CHARS),
          };
          recorded = amended;
          // `running` keeps other check-ins out, so the newest entry is still this one.
          await this.store.update((data) => void (data.history[0] = amended));
        }
      }
      const notice =
        why === undefined
          ? ""
          : `Heartbeat paused: ${why}. Used ${spendText(spend)}. /heartbeat resume starts it again.`;
      if (notice !== "")
        await raise(
          this.host,
          this.publisher,
          this.registrations.notice,
          occurrenceId,
          scope,
          settings,
          notice,
        );
      const verdict = {
        quiet: "Quiet: nothing needs attention.",
        alert: `Needs attention: ${clip(recorded.text, 200)}`,
        failed: `Failed: ${clip(recorded.text, 200)}`,
        skipped: `Skipped: ${clip(recorded.text, 200)}`,
      };
      return [verdict[recorded.outcome], `Used ${spendText(spend)} so far.`, notice]
        .filter(Boolean)
        .join(" ");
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
      data.failures = 0;
      data.spend = NO_SPEND;
      if (data.expires !== null) data.expires = this.clock() + LIFE_MS;
      data.next = nextBeat(settings, this.clock());
      return data.next;
    });
    return `Started: first check-in ${whenText(next, this.clock())}.`;
  }

  /** Stops check-ins nobody has renewed in 30 days. */
  private async expire(
    occurrenceId: string,
    scope: PluginHostScope,
    settings: Settings,
  ): Promise<string> {
    await this.pause();
    const notice =
      "Heartbeat expired after 30 days and is paused. /heartbeat resume renews it; /heartbeat keep stops it expiring.";
    await raise(
      this.host,
      this.publisher,
      this.registrations.notice,
      occurrenceId,
      scope,
      settings,
      notice,
    );
    return notice;
  }

  /** Allows the workspace checklist the person was shown whole: the one whose digest is `hash`, or none. */
  private async approve(session: Session, settings: Settings, hash?: string): Promise<string> {
    const { pending } = this.checklist(this.store.read(), settings);
    if (pending === undefined) return "No workspace checklist is waiting for approval.";
    if (hash !== pending.hash) {
      session.approving = true;
      return hash === undefined
        ? "Read the checklist here, then press Approve checklist in this panel."
        : "The file changed since it was shown; read it again, then approve.";
    }
    await this.store.update((data) => void (data.approved = pending.hash));
    return `Approved ${pending.path}.`;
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
    session.approving = false;
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    const settings = await this.settings(occurrenceId);
    switch (word.toLowerCase()) {
      case "now":
        session.notice = await this.beat(occurrenceId, scope, settings, true);
        break;
      case "beat": {
        const { paused, next, expires } = this.store.read();
        // Started before check-ins could expire: its 30 days begin now.
        if (!paused && expires === 0)
          await this.store.update((data) => void (data.expires = this.clock() + LIFE_MS));
        session.notice =
          paused || next === null || next > this.clock()
            ? ""
            : expires !== null && expires !== 0 && this.clock() >= expires
              ? await this.expire(occurrenceId, scope, settings)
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
      case "keep":
        await this.store.update((data) => void (data.expires = null));
        session.notice = "Check-ins no longer expire.";
        break;
      case "approve":
        session.notice = await this.approve(session, settings);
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
    session.approving = false;
    const settings = await this.settings(occurrenceId);
    if (value.kind === "input" && nodeId === "path") {
      session.draft = value.text;
      session.notice = "";
    } else if (value.kind === "press") {
      if (nodeId === "pause") session.notice = await this.pause();
      else if (nodeId === "resume") session.notice = await this.resume(settings);
      else if (nodeId === "review") session.notice = await this.approve(session, settings);
      else if (nodeId.startsWith("approve:"))
        session.notice = await this.approve(session, settings, nodeId.slice("approve:".length));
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
