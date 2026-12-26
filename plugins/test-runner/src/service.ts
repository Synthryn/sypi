import { realpathSync, rmSync } from "node:fs";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import {
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clip,
} from "@synthryn/sypi/sdk/host";
import type { Framework, Settings } from "./config.ts";
import { detect } from "./detect.ts";
import type { Host } from "./host.ts";
import { checkedInput, everything, inside, nameOf, type Request } from "./input.ts";
import { after, runPlan, type Job } from "./job.ts";
import { failedOf, type Run } from "./model.ts";
import { failedFiles, failedTests, type Panel, type Running, type View } from "./panel.ts";
import { plan, Refusal, type Plan, type Selection } from "./plan.ts";
import { card, modelNote, plain, succeeded, summaryLine } from "./report.ts";
import { reportFolder, type Tally } from "./run.ts";
import type { Store } from "./state.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };

export class TestRunner {
  /** The workspace by its real path, so a path the model spells either way compares equal. */
  private readonly workspace: string;
  private job: Job | undefined;
  /** The note computed for each request id: one request asks its hooks more than once. */
  private readonly notes = new Map<string, string>();

  constructor(
    private readonly host: Host,
    private readonly panel: Panel,
    workspace: string,
    private readonly store: Store,
  ) {
    this.workspace = realpathSync(workspace);
  }

  /** The request hook: after a run the user started, the next request carries its failures once. */
  async hook(input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request") return UNCHANGED;
    const key = JSON.stringify([input.scope.sessionId, input.scope.runId, input.requestId]);
    let note = this.notes.get(key);
    if (note === undefined) {
      note = this.store.pendingNote;
      this.store.pendingNote = "";
      this.notes.set(key, note);
      if (this.notes.size > 32) this.notes.delete(this.notes.keys().next().value as string);
    }
    return note === "" || input.instructions.length >= 128
      ? UNCHANGED
      : { status: "replaced", value: { instructions: [...input.instructions, note] } };
  }

  private frameworkFor(config: Settings, request: Request): Framework {
    const last = this.store.last();
    if (request.onlyFailed || request.subset) {
      if (!last) throw new Refusal("No run to repeat yet; run the tests first");
      return last.framework;
    }
    if (request.framework) return request.framework;
    if (config.framework !== "auto") return config.framework;
    const found = detect(this.workspace)[0];
    if (!found)
      throw new Refusal(
        "No test framework found (looked for vitest, jest, node:test, pytest, cargo and go files). Set `framework` or `commands` in the package settings.",
      );
    return found;
  }

  private selection(request: Request): Selection {
    const subset =
      request.subset ?? (request.onlyFailed ? failedOf(this.store.last() as Run) : undefined);
    const found = request.file === undefined ? undefined : inside(this.workspace, request.file);
    // A file named like an option must not be read as one.
    const file = found?.startsWith("-") ? `./${found}` : found;
    if (request.file !== undefined && found === undefined)
      throw new Refusal(`${request.file} is not a file or folder inside the workspace`);
    return { file, name: request.name, subset };
  }

  /** Starts a run, or joins the one already going when it is the same. */
  private start(
    occurrenceId: string,
    config: Settings,
    request: Request,
    trigger: Run["trigger"],
  ): Job {
    const framework = this.frameworkFor(config, request);
    const dir = reportFolder();
    let chosen: Plan;
    try {
      chosen = plan(framework, this.selection(request), this.workspace, config, dir);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    const key = chosen.command;
    if (this.job) {
      rmSync(dir, { recursive: true, force: true });
      if (this.job.key === key) return this.job;
      throw new Refusal(
        `A run is already going (${this.job.plan.scope}). Wait for it, or stop it first.`,
      );
    }
    const controller = new AbortController();
    const tally: Tally = { passed: 0, failed: 0, skipped: 0 };
    const startedAt = Date.now();
    const command = () => this.host.command(occurrenceId, chosen.argv, this.workspace);
    const done = this.finish(chosen, command, config, controller, tally, dir, trigger, startedAt);
    const job: Job = { key, plan: chosen, trigger, startedAt, tally, controller, done };
    this.job = job;
    void done.finally(() => {
      if (this.job === job) this.job = undefined;
    });
    return job;
  }

  private async finish(
    chosen: Plan,
    command: () => Promise<readonly string[]>,
    config: Settings,
    controller: AbortController,
    tally: Tally,
    dir: string,
    trigger: Run["trigger"],
    startedAt: number,
  ): Promise<Run> {
    const run = await runPlan(
      chosen,
      this.workspace,
      command,
      config,
      controller,
      tally,
      dir,
      trigger,
      startedAt,
    );
    this.store.add(run);
    if (trigger !== "tool" && config.tellModel) this.store.pendingNote = modelNote(run, config);
    return run;
  }

  private running(): Running | undefined {
    const { job } = this;
    return job
      ? {
          framework: job.plan.framework,
          scope: job.plan.scope,
          startedAt: job.startedAt,
          ...job.tally,
        }
      : undefined;
  }

  /** What a command or button reports back: its note, else how the last run ended. */
  private status(notice: string): string {
    const last = this.store.last();
    if (notice !== "") return clip(notice, 256);
    return last ? `${succeeded(last) ? "✓" : "✗"} ${summaryLine(last)}` : "shown";
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings,
    notice = "",
  ) {
    const view: View = {
      run: this.store.last(),
      history: this.store.history(),
      running: this.running(),
      notice,
      config,
    };
    await this.panel.show(occurrenceId, scope, view);
  }

  /**
   * Waits for `job` up to `budgetMs`, refreshing the panel as it goes (`shown.panel` tells whether it was);
   * undefined when the job is still running.
   */
  private async wait(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings,
    job: Job,
    budgetMs: number,
    shown = { panel: false },
  ): Promise<Run | undefined> {
    const end = Date.now() + budgetMs;
    for (;;) {
      const left = end - Date.now();
      if (left <= 0) return undefined;
      const tick = after(Math.min(config.progressSeconds * 1000, left));
      const run = await Promise.race([job.done, tick.promise]);
      tick.cancel();
      if (run) return run;
      // The panel is a courtesy: a failed refresh must not end the wait.
      await this.publish(occurrenceId, scope, config).then(
        () => (shown.panel = true),
        () => undefined,
      );
    }
  }

  /** `tests.run`: the result as the typed card the client draws as a tree. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    const config = await this.host.settings(occurrenceId, scope);
    let job: Job;
    try {
      job = this.start(occurrenceId, config, checkedInput(input), "tool");
    } catch (error) {
      if (error instanceof Refusal)
        return plain(`Not run: ${error.message}`, false) as PluginHostJson;
      throw error;
    }
    const mine = job.trigger === "tool";
    const stop = () => mine && job.controller.abort();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const shown = { panel: false };
      const run = await this.wait(
        occurrenceId,
        scope,
        config,
        job,
        Math.max(1000, remainingMs - 3000),
        shown,
      );
      if (!run)
        return plain(
          `The ${job.plan.framework} run (${job.plan.scope}) is still going after ${Math.round((Date.now() - job.startedAt) / 1000)} s. Call tests.run again to keep waiting for it.`,
          true,
        ) as PluginHostJson;
      // The model has the result now; the user's note for it would only repeat it.
      this.store.pendingNote = "";
      // A run that finished before any progress needs no panel; one that showed progress must not be left saying "running".
      if (shown.panel) await this.publish(occurrenceId, scope, config).catch(() => undefined);
      return card(run, config) as PluginHostJson;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** `/tests [failed|stop|<file>|<name>]`: with no argument the panel, otherwise a run first. */
  async command(occurrenceId: string, scope: PluginHostScope, text: string, remainingMs: number) {
    const config = await this.host.settings(occurrenceId, scope);
    const word = text.trim();
    if (word === "") {
      await this.publish(occurrenceId, scope, config);
      return { status: "shown" };
    }
    let notice = "";
    try {
      if (word === "stop") {
        this.job?.controller.abort();
        await this.job?.done;
        notice = "Stopped the run.";
      } else
        notice = await this.begin(
          occurrenceId,
          scope,
          config,
          this.requestOf(word),
          "command",
          remainingMs,
        );
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      notice = error.message;
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: this.status(notice) };
  }

  private requestOf(word: string): Request {
    if (word === "all") return everything();
    if (word === "failed") return everything({ onlyFailed: true });
    if (inside(this.workspace, word) !== undefined)
      return { file: word, name: undefined, onlyFailed: false };
    return everything({ name: nameOf(word) });
  }

  /** Starts a run and waits for it as long as the caller's deadline allows; returns what to tell the user. */
  private async begin(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings,
    request: Request,
    trigger: Run["trigger"],
    remainingMs: number,
  ): Promise<string> {
    return this.report(
      occurrenceId,
      scope,
      config,
      this.start(occurrenceId, config, request, trigger),
      remainingMs,
    );
  }

  /** Waits for `job` as long as the caller's deadline allows; returns what to tell the user. */
  private async report(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Settings,
    job: Job,
    remainingMs: number,
  ): Promise<string> {
    const run = await this.wait(
      occurrenceId,
      scope,
      config,
      job,
      Math.max(1000, remainingMs - 3000),
    );
    // A finished run is the panel's status line already; only a run still going needs a note.
    return run
      ? ""
      : `Running ${job.plan.framework} (${job.plan.scope}); press Refresh to see how it went.`;
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value, remainingMs } = params;
    const config = await this.host.settings(occurrenceId, scope);
    const [kind = "", what = "", index = ""] = nodeId.split(":");
    const last = this.store.last();
    let notice = "";
    try {
      if (value.kind !== "press") notice = "Not changed: that action is not supported.";
      else if (kind === "refresh") {
        notice = this.job
          ? await this.report(occurrenceId, scope, config, this.job, remainingMs)
          : "";
      } else if (kind === "stop") {
        this.job?.controller.abort();
        await this.job?.done;
        notice = "Stopped the run.";
      } else if (kind === "run" && what === "all")
        notice = await this.begin(occurrenceId, scope, config, everything(), "panel", remainingMs);
      else if (kind === "run" && what === "failed")
        notice = await this.begin(
          occurrenceId,
          scope,
          config,
          everything({ onlyFailed: true }),
          "panel",
          remainingMs,
        );
      else if (kind === "run" && what === "file") {
        const file = failedFiles(last)[Number(index)];
        notice = file
          ? await this.begin(
              occurrenceId,
              scope,
              config,
              everything({ file }),
              "panel",
              remainingMs,
            )
          : "That file is no longer in the last run.";
      } else if (kind === "run" && what === "test") {
        const test = failedTests(last)[Number(index)];
        notice = test
          ? await this.begin(
              occurrenceId,
              scope,
              config,
              everything({ subset: [test] }),
              "panel",
              remainingMs,
            )
          : "That test is no longer in the last run.";
      } else notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      notice = error.message;
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: this.status(notice) };
  }
}
