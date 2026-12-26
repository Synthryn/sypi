import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { modelAgent } from "./agent.ts";
import type { Bench } from "./bench.ts";
import { runExperiment, report, type Agent } from "./engine.ts";
import { Worktrees } from "./git.ts";
import type { Host } from "./host.ts";
import { IDLE, panelChildren } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { settingsOf } from "./settings.ts";
import type { Store } from "./store.ts";

export const USAGE =
  "Use /autoresearch start <name> <goal>, /autoresearch stop or /autoresearch status";

/** `/autoresearch`: start, stop and view experiments. */
export class Autoresearch {
  private running: { name: string; controller: AbortController } | undefined;
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    private readonly bench: Bench,
    private readonly workspace: string,
    private readonly publisher: Publisher | undefined,
    /** Replaces the model step; tests pass a fake one. */
    private readonly agent?: (occurrenceId: string, git: Worktrees) => Agent,
  ) {}

  private async show(occurrenceId: string, scope: PluginHostScope, name?: string) {
    const meta = name === undefined ? this.store.latest() : this.store.meta(name);
    await this.publisher
      ?.panel(
        occurrenceId,
        scope,
        panelChildren(meta, meta ? this.store.results(meta.name) : []),
        meta ? report(meta, this.store.results(meta.name)) : IDLE,
      )
      .catch(() => undefined);
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: string,
    signal: AbortSignal,
  ): Promise<string> {
    const [verb = "", name = "", ...goal] = argument.trim().split(/\s+/u);
    if (verb === "stop") {
      if (!this.running) return "No experiment is running.";
      this.running.controller.abort();
      return `Stopping ${this.running.name}.`;
    }
    if (verb === "status" || verb === "") {
      const meta = this.store.latest();
      await this.show(occurrenceId, scope);
      return meta ? report(meta, this.store.results(meta.name)) : IDLE;
    }
    if (verb !== "start" || name === "" || goal.length === 0) return USAGE;
    if (this.running) return `${this.running.name} is already running: /autoresearch stop ends it.`;
    const settings = settingsOf(await this.host.configuration(occurrenceId));
    if (settings.benchmark === "" || settings.metric === "")
      return "Set the benchmark command and the metric in the package settings first.";
    const ok = await this.host.effect(
      occurrenceId,
      {
        kind: "dialog.ask",
        dialog: "confirm",
        title: `Run the benchmark for autoresearch/${name}?`,
        message:
          `Runs “${settings.benchmark}” (no shell) in a new git worktree on branch autoresearch/${name}, ` +
          `up to ${settings.maxIterations} iterations and ${settings.maxMinutes} minutes, ${settings.runTimeout}s per run. ` +
          `The benchmark runs code the model has edited, ` +
          (settings.sandbox
            ? `under your command rules and command sandbox; with the sandbox off it can reach anything you can. `
            : `with your user rights, and can reach anything you can. `) +
          `Your checkout and branch are not touched, and nothing is merged.`,
        confirmLabel: "Run",
        declineLabel: "Cancel",
      },
      120_000,
      signal,
    );
    const answer = ok.status === "completed" ? (ok.value as { confirmed?: boolean } | null) : null;
    if (answer?.confirmed !== true) return "Not approved: nothing was run.";
    const own = new AbortController();
    const stopper = () => own.abort();
    signal.addEventListener("abort", stopper, { once: true });
    if (signal.aborted) own.abort();
    this.running = { name, controller: own };
    try {
      const git = new Worktrees(this.workspace);
      const { meta, results } = await runExperiment(
        {
          git,
          store: this.store,
          bench: this.bench,
          agent: this.agent
            ? this.agent(occurrenceId, git)
            : modelAgent(this.host, occurrenceId, git),
          ...(settings.sandbox
            ? {
                prepare: (argv, cwd, stop) => this.host.command(occurrenceId, argv, cwd, stop),
              }
            : {}),
          update: async (m, r) => {
            await this.publisher
              ?.panel(occurrenceId, scope, panelChildren(m, r), report(m, r))
              .catch(() => undefined);
          },
        },
        name,
        goal.join(" "),
        settings,
        own.signal,
      );
      return report(meta, results);
    } finally {
      this.running = undefined;
      signal.removeEventListener("abort", stopper);
    }
  }
}
