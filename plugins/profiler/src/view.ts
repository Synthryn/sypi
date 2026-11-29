import { randomUUID } from "node:crypto";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { Profiler } from "./consumer.ts";
import { IDLE, VIEW } from "./declarations.ts";
import { interactionsOf, panelChildren, type Drawn } from "./panel.ts";
import { Refusal } from "./run.ts";

const OPEN = /^open\s+/u;
const RUN = /^run\s+/u;

/** The `/profiler` panel: a command or a file typed in, the latest report below. */
export class View {
  private readonly revisions = new Map<string, string>();
  /** Sessions whose person opened /profiler: tool calls refresh their panel. */
  private readonly opened = new Set<string>();

  constructor(
    private readonly profiler: Profiler,
    private readonly registration: { registrationId: string; revision: string },
    private readonly drawn: Drawn,
  ) {}

  private async publish(occurrenceId: string, scope: PluginHostScope, notice: string) {
    const children = panelChildren({
      report: this.profiler.last.get(scope.sessionId),
      notice,
      drawn: this.drawn,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.profiler.host.effect(occurrenceId, {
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
            pluginId: this.profiler.host.instance.package.id,
            pluginGeneration: this.profiler.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: notice === "" ? IDLE : notice.slice(0, 1024) },
          root: { kind: "group", nodeId: "profile", label: "Profiler", children },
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
      // The profile already ran; a stale panel must not turn its result into a failure.
    }
  }

  /** `/profiler`, `/profiler open <file>`, `/profiler run <command>` or `/profiler <command>`. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: unknown,
    remainingMs: number,
    signal: AbortSignal,
  ) {
    if (scope.profileId !== this.profiler.host.instance.profileId)
      throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 1024)
    )
      throw new Error("Use /profiler [open <file> | run <command> | <command>]");
    const text = typeof argument === "string" ? argument.trim() : "";
    this.opened.add(scope.sessionId);
    const notice =
      text === "" ? "" : await this.start(occurrenceId, scope, text, remainingMs, signal);
    await this.publish(occurrenceId, scope, notice);
    return { status: "shown" };
  }

  /** Runs what was typed and keeps its report for the panel; the notice says how it went. */
  private async start(
    occurrenceId: string,
    scope: PluginHostScope,
    text: string,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<string> {
    const config = await this.profiler.host.settings(occurrenceId, scope);
    const file = OPEN.test(text);
    const body = text.replace(OPEN, "").replace(RUN, "");
    const outcome = await this.profiler.guard(file ? "read" : "run", async () => {
      if (!config.enabled) throw new Refusal("The profiler is turned off in its settings.");
      return file
        ? this.profiler.read(config, body)
        : this.profiler.run(occurrenceId, config, body, undefined, remainingMs, signal);
    });
    this.profiler.last.set(scope.sessionId, outcome);
    return outcome.ok ? "" : outcome.summary;
  }

  /** A command or file typed into the panel, or Refresh. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"], signal: AbortSignal) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.profiler.host.instance.profileId)
      throw new Error("Profile mismatch");
    this.opened.add(scope.sessionId);
    let notice = "That action is no longer available.";
    if (value.kind === "press" && nodeId === "refresh") notice = "";
    else if (value.kind === "input" && (nodeId === "run" || nodeId === "open")) {
      const typed = value.text.trim();
      notice =
        typed === ""
          ? ""
          : await this.start(
              occurrenceId,
              scope,
              nodeId === "open" ? `open ${typed}` : typed,
              params.remainingMs,
              signal,
            );
    }
    await this.publish(occurrenceId, scope, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }
}
