import { randomUUID } from "node:crypto";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { interactionsOf, type Drawn } from "../../profiler/src/panel.ts";
import { Refusal } from "../../profiler/src/run.ts";
import { baselineName } from "./baselines.ts";
import type { Benchmarks, Request } from "./consumer.ts";
import { IDLE, VIEW } from "./declarations.ts";
import { panelChildren } from "./panel.ts";

const USAGE =
  "Use /bench [run [suite] [--baseline name] [--save name] | save <name> | compare <name>]";

/** `run [suite] [--baseline x] [--save y]` into a request. */
export function runRequest(args: readonly string[]): Request {
  let suite: string | undefined;
  let baseline: string | undefined;
  let saveAs: string | undefined;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at] as string;
    if (word === "--baseline" || word === "--save") {
      const value = args[++at];
      if (value === undefined) throw new Refusal(USAGE);
      if (word === "--save") saveAs = value;
      else baseline = value;
    } else if (suite === undefined) suite = word;
    else throw new Refusal(USAGE);
  }
  return { suite, baseline, saveAs };
}

/** The `/bench` panel: a suite to run, a name to save under or compare with, the latest results below. */
export class View {
  private readonly revisions = new Map<string, string>();
  /** Sessions whose person opened /bench: tool calls refresh their panel. */
  private readonly opened = new Set<string>();

  constructor(
    private readonly bench: Benchmarks,
    private readonly registration: { registrationId: string; revision: string },
    private readonly drawn: Drawn,
  ) {}

  private async publish(occurrenceId: string, scope: PluginHostScope, notice: string) {
    const config = await this.bench.host.settings(occurrenceId, scope);
    const children = panelChildren({
      last: this.bench.last.get(scope.sessionId),
      suites: this.bench.suites(config),
      baselines: this.bench.baselines.names(),
      notice,
      drawn: this.drawn,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.bench.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.registration.revision,
      delivery: {
        kind: "panel",
        view: {
          target: {
            identity: {
              runtimeId: scope.runtimeId,
              historyId: scope.historyId,
              sessionId: scope.sessionId,
            },
            operationId: scope.operationId,
          },
          execution: {
            profileId: scope.profileId,
            runId: scope.runId,
            generation: scope.generation,
            configRevision: scope.configRevision,
          },
          scope: {
            pluginId: this.bench.host.instance.package.id,
            pluginGeneration: this.bench.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: notice === "" ? IDLE : notice.slice(0, 1024) },
          root: { kind: "group", nodeId: "bench", label: "Benchmarks", children },
        },
      },
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Shows the panel again after a tool call changed what it tells, if the person has it open. */
  async refresh(occurrenceId: string, scope: PluginHostScope): Promise<void> {
    if (!this.opened.has(scope.sessionId)) return;
    try {
      await this.publish(occurrenceId, scope, "");
    } catch {
      // The tool already ran; a stale panel must not turn its result into a failure.
    }
  }

  /** `/bench`, `/bench run ...`, `/bench save <name>`, `/bench compare <name>`. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: unknown,
    remainingMs: number,
    signal: AbortSignal,
  ) {
    if (scope.profileId !== this.bench.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 1024)
    )
      throw new Error(USAGE);
    const text = typeof argument === "string" ? argument.trim() : "";
    this.opened.add(scope.sessionId);
    const notice =
      text === ""
        ? ""
        : await this.start(occurrenceId, scope, text.split(/\s+/u), remainingMs, signal);
    await this.publish(occurrenceId, scope, notice);
    return { status: "shown" };
  }

  /** Does what was typed; the notice says how it went (empty when there is nothing to say). */
  private async start(
    occurrenceId: string,
    scope: PluginHostScope,
    words: readonly string[],
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<string> {
    const config = await this.bench.host.settings(occurrenceId, scope);
    const [verb = "", ...rest] = words;
    const outcome = await this.bench.guard("", async () => {
      if (!config.enabled)
        throw new Refusal("The benchmarks plugin is turned off in its settings.");
      if (verb === "save" && rest.length === 1)
        return this.bench.save(scope.sessionId, config, baselineName(rest[0]));
      if (verb === "compare" && rest.length === 1)
        return this.bench.compare(scope.sessionId, config, baselineName(rest[0]));
      if (verb === "run")
        return this.bench.run(
          occurrenceId,
          scope.sessionId,
          config,
          runRequest(rest),
          remainingMs,
          signal,
        );
      throw new Refusal(USAGE);
    });
    return outcome.ok ? "" : outcome.summary;
  }

  /** A suite, a baseline name to save or compare with typed into the panel, or Refresh. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"], signal: AbortSignal) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.bench.host.instance.profileId) throw new Error("Profile mismatch");
    this.opened.add(scope.sessionId);
    let notice = "That action is no longer available.";
    if (value.kind === "press" && nodeId === "refresh") notice = "";
    else if (
      value.kind === "input" &&
      (nodeId === "run" || nodeId === "save" || nodeId === "compare")
    ) {
      const typed = value.text.trim();
      notice =
        nodeId === "run" && typed === ""
          ? await this.start(occurrenceId, scope, ["run"], params.remainingMs, signal)
          : typed === ""
            ? ""
            : await this.start(
                occurrenceId,
                scope,
                [nodeId, ...typed.split(/\s+/u)],
                params.remainingMs,
                signal,
              );
    }
    await this.publish(occurrenceId, scope, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }
}
