import {
  addSpend,
  budgetOf,
  clip,
  NO_SPEND,
  overBudget,
  spendText,
  type Budget,
  type PluginHostMethodMap,
  type PluginHostScope,
  TurnError,
} from "@synthryn/sypi/sdk/host";
import { noticeDelivery, panelDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import { firstRun, nextRun, parseWhen, ScheduleError, whenText, inText } from "./rules.ts";
import {
  expiry,
  LIFE_MS,
  MAX_FAILURES,
  MAX_JOBS,
  RESULT_CHARS,
  TEXT_CHARS,
  type Data,
  type Job,
  type Store,
} from "./store.ts";
import { DRAFT_BYTES, fallbackText, IDLE, panelChildren } from "./view.ts";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";

type Params = PluginHostMethodMap["plugin.view.action"]["params"];
interface Registration {
  readonly registrationId: string;
  readonly revision: string;
}
interface Session {
  notice: string;
  draft: string;
}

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
    delivery: ContributionDelivery,
  ) {
    const run = this.queue.then(() => this.send(occurrenceId, scope, registration, delivery));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async send(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: Registration,
    delivery: ContributionDelivery,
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
    });
    const { value } = result;
    if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
    const revision =
      value !== null && typeof value === "object" && "revision" in value
        ? value["revision"]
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
      if (word === "keep") {
        job.expires = null;
        return `#${id} no longer expires${job.paused ? `; /schedule resume ${id} starts it again` : ""}.`;
      }
      if (word === "pause") {
        job.paused = true;
        return `Paused #${id}.`;
      }
      if (word === "resume") {
        if (job.next === null) throw new ScheduleError(`#${id} was one-time and has fired.`);
        const now = this.clock();
        job.paused = false;
        // Resuming is the person looking again: a fresh 30 days, failure count and budget.
        if (job.expires !== null && expiry(job) !== undefined) job.expires = now + LIFE_MS;
        job.failures = 0;
        job.spend = NO_SPEND;
        // A schedule paused past its time fires from now on its pattern, not at once.
        if (job.next <= now) job.next = firstRun(job.rule, now);
        return `Resumed #${id}${job.next === null ? "" : `: next ${whenText(job.next, now)}`}.`;
      }
      data.jobs = data.jobs.filter((item) => item !== job);
      return `Deleted #${id}.`;
    });
  }

  /** Marks one schedule as run now and moves it to its next time; the chosen ones are due or named. */
  private take(
    id: number | undefined,
    promptsBlocked: boolean,
  ): Promise<{ chosen: Job[]; expired: Job[]; stuck: Job[]; blocked: Job[] }> {
    return this.store.update((data) => {
      const now = this.clock();
      // A schedule past its expiry is paused instead of fired; being paused, it is told of once.
      const expired =
        id === undefined
          ? data.jobs.filter(
              (job) => !job.paused && job.next !== null && now >= (expiry(job) ?? Infinity),
            )
          : [];
      for (const job of expired) job.paused = true;
      const duePrompts =
        id === undefined
          ? data.jobs.filter(
              (job) => job.kind === "run" && !job.paused && job.next !== null && job.next <= now,
            )
          : [];
      // Only runs cut off by a stop leave this count on a schedule that is not paused yet.
      const stuck = duePrompts.filter((job) => (job.failures ?? 0) >= MAX_FAILURES);
      // Paused rather than left due, which would wake the command again at once, or used up unrun.
      const blocked = promptsBlocked ? duePrompts.filter((job) => !stuck.includes(job)) : [];
      for (const job of [...stuck, ...blocked]) job.paused = true;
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
        // Counted as failed until it answers, so a run that takes the process down is not free.
        if (job.kind === "run") job.failures = (job.failures ?? 0) + 1;
        if (job.next !== null && job.next <= now) job.next = nextRun(job.rule, now);
        else if (job.rule.kind === "once" || job.rule.kind === "reset") job.next = null;
      }
      return structuredClone({ chosen, expired, stuck, blocked });
    });
  }

  /** Saves a run's result; answers why the schedule is now paused, if it is. */
  private record(id: number, last: NonNullable<Job["last"]>, budget?: Budget, usage?: unknown) {
    return this.store.update((data) => {
      const job = data.jobs.find((item) => item.id === id);
      if (!job) return undefined;
      job.last = last;
      if (budget === undefined) return undefined;
      job.spend = addSpend(job.spend ?? NO_SPEND, usage);
      // A failed one is already counted, unless a resume meanwhile cleared the count.
      job.failures = last.ok ? 0 : Math.max(job.failures ?? 0, 1);
      const why =
        job.failures >= MAX_FAILURES
          ? `failed ${job.failures} times in a row`
          : overBudget(job.spend, budget);
      if (why === undefined || job.next === null || job.paused) return undefined;
      job.paused = true;
      return why;
    });
  }

  private notify(occurrenceId: string, scope: PluginHostScope, message: string) {
    return this.publish(
      occurrenceId,
      scope,
      this.registrations.notice,
      noticeDelivery(this.host.instance, scope, message),
    );
  }

  /** Runs what is due, or the named schedule now. Prompts need the person's command: only `invoke` calls this. */
  private async fire(occurrenceId: string, scope: PluginHostScope, id: number | undefined) {
    const config = ((await this.host.configuration(occurrenceId)) ?? {}) as Record<string, unknown>;
    let budget: Budget | undefined;
    let problem = "";
    try {
      budget = budgetOf(config);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (budget === undefined && id !== undefined && find(this.store.read(), id).kind === "run")
      throw new ScheduleError(problem);
    const { chosen, expired, stuck, blocked } = await this.take(id, budget === undefined);
    const done: string[] = [];
    for (const job of stuck) {
      const notice = `Schedule #${job.id} did not finish ${job.failures} times in a row and is paused. /schedule resume ${job.id} starts it again.`;
      await this.notify(occurrenceId, scope, notice);
      done.push(notice);
    }
    for (const job of blocked) {
      const notice = `Schedule #${job.id} did not run and is paused: ${problem}. Correct the setting, then /schedule fire ${job.id} runs it${job.rule.kind === "once" || job.rule.kind === "reset" ? "" : ` and /schedule resume ${job.id} starts it again`}.`;
      await this.notify(occurrenceId, scope, notice);
      done.push(notice);
    }
    for (const job of expired) {
      const notice = `Schedule #${job.id} expired after 30 days and is paused. /schedule resume ${job.id} renews it for 30 more; /schedule keep ${job.id} stops it expiring.`;
      await this.notify(occurrenceId, scope, notice);
      done.push(notice);
    }
    if (chosen.length === 0) return done.join(" ") || "Nothing is due.";
    for (const job of chosen) {
      const at = this.clock();
      if (job.kind === "remind") {
        await this.notify(occurrenceId, scope, `Reminder: ${job.text}`);
        await this.record(job.id, { at, ok: true, jobId: "", result: "" });
        done.push(`Reminded #${job.id}.`);
        continue;
      }
      const { usage, ...result } = await this.run(occurrenceId, job, at);
      const paused = await this.record(job.id, result, budget, usage);
      const spent = spendText(addSpend(job.spend ?? NO_SPEND, usage));
      done.push(
        `${result.ok ? "Ran" : "Failed"} #${job.id}${result.ok ? "" : `: ${clip(result.result, 120)}`} (${spent} so far).`,
      );
      if (paused !== undefined) {
        const notice = `Schedule #${job.id} ${paused} and is paused. /schedule resume ${job.id} starts it again.`;
        await this.notify(occurrenceId, scope, notice);
        done.push(notice);
      }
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
      if (answer.status !== "completed") throw new TurnError(answer);
      const { value } = answer;
      const reply =
        value !== null &&
        typeof value === "object" &&
        "text" in value &&
        typeof value["text"] === "string"
          ? value["text"]
          : "";
      report("exited", reply);
      return {
        at,
        ok: true,
        jobId: registered ? jobId : "",
        result: clip(reply, RESULT_CHARS),
        usage: value,
      };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      report("failed", why);
      return {
        at,
        ok: false,
        jobId: registered ? jobId : "",
        result: clip(why, RESULT_CHARS),
        usage: error,
      };
    }
  }

  /**
   * `/schedule`: with nothing or `list` the panel; `pause|resume|keep|delete <n>`; `fire [<n>]` runs what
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
      else if (verb === "pause" || verb === "resume" || verb === "keep")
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
        if (nodeId === "add") {
          session.notice = await this.add(session.draft);
          session.draft = "";
        } else if (nodeId === "refresh") session.notice = "";
        // The host asks "Sure?" before it sends a press on a Delete button.
        else if (verb === "pause" || verb === "resume" || verb === "delete")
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
}
