import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { noticeDelivery, panelDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { firstRun, nextRun, parseWhen, ScheduleError, whenText, inText } from "./rules.ts";
import { MAX_JOBS, RESULT_CHARS, TEXT_CHARS, type Data, type Job, type Store } from "./store.ts";
import { DRAFT_BYTES, earliest, fallbackText, IDLE, panelChildren } from "./view.ts";

type Params = PluginHostMethodMap["plugin.view.action"]["params"];
interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
interface Session {
  notice: string;
  draft: string;
  /** The schedule whose delete awaits the person's word. */
  deleting?: number | undefined;
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const FORMS =
  "Say what to do: “… run: <prompt>” asks the agent, “… remind me to <text>” shows a reminder.";

/** `run: summarize PRs` or `remind me to check the deploy`: what the schedule does. */
export function parseAction(text: string): { kind: Job["kind"]; text: string } {
  const body = text.replace(/^[\s,;:–-]+/u, "");
  const run = /^run\b\s*:?\s*/iu.exec(body);
  const remind = /^remind\b(?:\s+me)?\s*(?::|to\b|that\b|about\b)?\s*/iu.exec(body);
  const found = run ?? remind;
  if (found === null) throw new ScheduleError(FORMS);
  const what = body.slice(found[0].length).trim();
  if (what === "") throw new ScheduleError(FORMS);
  if (what.length > TEXT_CHARS) throw new ScheduleError(`Keep it under ${TEXT_CHARS} characters.`);
  return { kind: run === null ? "remind" : "run", text: what };
}

const idOf = (word: string): number => {
  const id = Number(word.replace(/^#/u, ""));
  if (!Number.isSafeInteger(id) || id < 1)
    throw new ScheduleError("Name a schedule by its number, like /schedule delete 2.");
  return id;
};
const find = (data: Data, id: number): Job => {
  const job = data.jobs.find((item) => item.id === id);
  if (job === undefined) throw new ScheduleError(`No schedule #${id}.`);
  return job;
};

/** The /schedule command and its panel: the schedules in the data folder, and what firing one does. */
export class Scheduler {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registrations: {
      readonly panel: Registration;
      readonly notice: Registration;
    },
    private readonly store: Store,
    private readonly clock: () => number = Date.now,
  ) {}

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { notice: "", draft: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** Publications are serial: each one needs the revision the last one returned. */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    delivery: unknown,
  ) {
    const run = this.queue.then(() => this.send(occurrenceId, scope, registration, delivery));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async send(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    delivery: unknown,
  ) {
    const key = JSON.stringify([
      registration.registrationId,
      scope.sessionId,
      scope.operationId,
      scope.runId,
    ]);
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? registration.revision,
      delivery,
    } as never);
    const { value } = result;
    if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
    const revision =
      value !== null && typeof value === "object" && "revision" in value
        ? value.revision
        : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  private async draw(occurrenceId: string, scope: PluginHostScope) {
    const session = this.session(scope);
    const shown = {
      jobs: this.store.read().jobs,
      now: this.clock(),
      notice: session.notice,
      draft: session.draft,
      deleting: session.deleting,
    };
    await this.publish(
      occurrenceId,
      scope,
      this.registrations.panel,
      panelDelivery(this.host.instance, scope, panelChildren(shown), fallbackText(shown)),
    );
  }

  private async add(text: string): Promise<string> {
    const now = this.clock();
    const { rule, spec, rest } = parseWhen(text, now);
    const action = parseAction(rest);
    const next = firstRun(rule, now);
    if (next === null) throw new ScheduleError("That schedule never fires.");
    return this.store.update((data) => {
      if (data.jobs.length >= MAX_JOBS)
        throw new ScheduleError(`${MAX_JOBS} schedules is the most: delete one first.`);
      const job: Job = {
        id: data.seq + 1,
        ...action,
        spec,
        rule,
        next,
        paused: false,
        created: now,
        runs: 0,
      };
      data.seq = job.id;
      data.jobs.push(job);
      return `Added #${job.id} (${spec}): ${action.kind === "run" ? "runs" : "reminds"} ${whenText(next, now)}, ${inText(next, now)}.`;
    });
  }

  private change(word: string, id: number): Promise<string> {
    return this.store.update((data) => {
      const job = find(data, id);
      if (word === "pause") {
        job.paused = true;
        return `Paused #${id}.`;
      }
      if (word === "resume") {
        if (job.next === null) throw new ScheduleError(`#${id} was one-time and has fired.`);
        const now = this.clock();
        job.paused = false;
        // A schedule paused past its time fires from now on its pattern, not at once.
        if (job.next <= now) job.next = firstRun(job.rule, now);
        return `Resumed #${id}${job.next === null ? "" : `: next ${whenText(job.next, now)}`}.`;
      }
      data.jobs = data.jobs.filter((item) => item !== job);
      return `Deleted #${id}.`;
    });
  }

  /** Marks one schedule as run now and moves it to its next time; the chosen ones are due or named. */
  private take(id: number | undefined): Promise<Job[]> {
    return this.store.update((data) => {
      const now = this.clock();
      const taken =
        id === undefined
          ? data.jobs
              .filter((job) => !job.paused && job.next !== null && job.next <= now)
              .toSorted((a, b) => (a.next ?? 0) - (b.next ?? 0))
          : [find(data, id)];
      // Reminders cost nothing; a prompt takes the whole command, so one runs per call.
      const prompt = taken.find((job) => job.kind === "run");
      const chosen = [...taken.filter((job) => job.kind === "remind"), ...(prompt ? [prompt] : [])];
      for (const job of chosen) {
        job.runs += 1;
        if (job.next !== null && job.next <= now) job.next = nextRun(job.rule, now);
        else if (job.rule.kind === "once") job.next = null;
      }
      return structuredClone(chosen);
    });
  }

  private record(id: number, last: NonNullable<Job["last"]>) {
    return this.store.update((data) => {
      const job = data.jobs.find((item) => item.id === id);
      if (job) job.last = last;
    });
  }

  /** Runs what is due, or the named schedule now. Prompts need the person's command: only `invoke` calls this. */
  private async fire(occurrenceId: string, scope: PluginHostScope, id: number | undefined) {
    const jobs = await this.take(id);
    if (jobs.length === 0) return "Nothing is due.";
    const done: string[] = [];
    for (const job of jobs) {
      const at = this.clock();
      if (job.kind === "remind") {
        await this.publish(
          occurrenceId,
          scope,
          this.registrations.notice,
          noticeDelivery(this.host.instance, scope, `Reminder: ${job.text}`),
        );
        await this.record(job.id, { at, ok: true, jobId: "", result: "" });
        done.push(`Reminded #${job.id}.`);
        continue;
      }
      const result = await this.run(occurrenceId, job, at);
      await this.record(job.id, result);
      done.push(
        `${result.ok ? "Ran" : "Failed"} #${job.id}${result.ok ? "" : `: ${clip(result.result, 120)}`}.`,
      );
    }
    return done.join(" ");
  }

  /** A prompt as a job in the host's Jobs tray: the agent answers read-only, the answer is the job's output. */
  private async run(occurrenceId: string, job: Job, at: number) {
    const jobId = `schedule-${job.id}-${at}`;
    let registered = false;
    try {
      const tray = await this.host.effect(occurrenceId, {
        kind: "job.register",
        jobId,
        title: `Scheduled #${job.id}: ${clip(job.text, 100)}`,
        stoppable: false,
      });
      registered = tray.status === "completed";
    } catch {
      // The tray is a convenience: the prompt still runs without it.
    }
    const report = (status: "exited" | "failed", append: string) => {
      if (registered)
        this.host.report({
          jobId,
          status,
          exitCode: status === "exited" ? 0 : 1,
          append: clip(append, 8000),
        });
    };
    try {
      const answer = await this.host.effect(
        occurrenceId,
        { kind: "model.submit", text: job.text, admission: "read-only" },
        120_000,
      );
      if (answer.status !== "completed")
        throw new Error(`${answer.status}${answer.reason ? ` (${answer.reason})` : ""}`);
      const { value } = answer;
      const reply =
        value !== null &&
        typeof value === "object" &&
        "text" in value &&
        typeof value.text === "string"
          ? value.text
          : "";
      report("exited", reply);
      return {
        at,
        ok: true,
        jobId: registered ? jobId : "",
        result: clip(reply, RESULT_CHARS),
      };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      report("failed", why);
      return {
        at,
        ok: false,
        jobId: registered ? jobId : "",
        result: clip(why, RESULT_CHARS),
      };
    }
  }

  /**
   * `/schedule`: with nothing or `list` the panel; `pause|resume|delete <n>`; `fire [<n>]` runs what
   * is due (or schedule n now); anything else is a new schedule such as `every weekday 9:00 run: …`.
   */
  async invoke(occurrenceId: string, scope: PluginHostScope, argument: string): Promise<string> {
    const session = this.session(scope);
    const said = argument.trim();
    const [word = ""] = said.split(/\s+/u);
    const rest = said.slice(word.length).trim();
    const verb = word.toLowerCase();
    try {
      if (verb === "" || verb === "list") session.notice = "";
      else if (verb === "pause" || verb === "resume")
        session.notice = await this.change(verb, idOf(rest));
      else if (["delete", "remove", "rm", "cancel"].includes(verb))
        session.notice = await this.change("delete", idOf(rest));
      else if (verb === "fire")
        session.notice = await this.fire(occurrenceId, scope, rest === "" ? undefined : idOf(rest));
      else session.notice = await this.add(verb === "add" ? rest : said);
    } catch (error) {
      if (!(error instanceof ScheduleError)) throw error;
      session.notice = error.message;
    }
    await this.draw(occurrenceId, scope);
    return clip(session.notice || (this.store.read().jobs.length === 0 ? IDLE : "shown"), 256);
  }

  /** A press or the typed field in the panel; prompts cannot run from here (a view may not submit turns). */
  async action(params: Params): Promise<string> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const session = this.session(scope);
    try {
      if (value.kind === "input" && nodeId === "draft") {
        if (Buffer.byteLength(value.text) > DRAFT_BYTES)
          throw new ScheduleError("That text is too long.");
        session.draft = value.text;
        session.notice = "";
      } else if (value.kind === "press") {
        const [verb = "", at = ""] = nodeId.split(":");
        if (verb === "remove" && session.deleting === idOf(at)) {
          session.deleting = undefined;
          session.notice = await this.change("delete", idOf(at));
        } else if (nodeId === "add") {
          session.notice = await this.add(session.draft);
          session.draft = "";
        } else if (nodeId === "refresh") session.notice = "";
        else if (verb === "delete") {
          session.deleting = idOf(at);
          session.notice = `Delete #${session.deleting}? It stops firing and cannot be restored.`;
        } else if (verb === "keep") {
          session.deleting = undefined;
          session.notice = "";
        } else if (verb === "pause" || verb === "resume")
          session.notice = await this.change(verb, idOf(at));
        else if (nodeId.startsWith("client:"))
          session.notice =
            "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
        else session.notice = "That action is no longer available.";
      } else session.notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof ScheduleError)) throw error;
      session.notice = error.message;
    }
    await this.draw(occurrenceId, scope);
    return clip(session.notice || "ok", 256);
  }

  /** The earliest time anything fires; for tests and diagnostics. */
  next(): number | undefined {
    return earliest(this.store.read().jobs);
  }
}
