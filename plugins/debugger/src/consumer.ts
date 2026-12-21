import { randomUUID } from "node:crypto";
import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import { availability } from "./adapters.ts";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root } from "./declarations.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import { result, visibleFrames, whereIs } from "./results.ts";
import { DebugError, DebugSession } from "./session.ts";
import { runTool } from "./tools.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal before anything ran. */
export class Refusal extends Error {}

interface Context {
  viewRevision: string;
  notice: string;
}

export class DebugConsumer {
  private readonly sessions = new Map<string, DebugSession>();
  private readonly contexts = new Map<string, Context>();
  /** Sessions whose person opened /debug: their panel follows the calls. */
  private readonly opened = new Set<string>();

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
  ) {}

  /** The runtime is going away: no program may outlive it. */
  killAll(): void {
    for (const session of this.sessions.values()) session.kill();
  }

  private session(scope: PluginHostScope): DebugSession {
    let session = this.sessions.get(scope.sessionId);
    if (!session) {
      session = new DebugSession();
      this.sessions.set(scope.sessionId, session);
    }
    return session;
  }

  private async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return configuration(captured.configuration);
  }

  private context(scope: PluginHostScope): Context {
    const key = JSON.stringify([scope.operationId, scope.runId]);
    let context = this.contexts.get(key);
    if (!context) {
      context = { viewRevision: this.view.revision, notice: "" };
      this.contexts.set(key, context);
    }
    return context;
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const executed = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (executed.status !== "completed")
      throw new Error(`${effect.kind}: ${executed.status} (${executed.reason ?? "unknown"})`);
    return executed.value;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
  ) {
    const session = this.session(scope);
    const frames =
      session.state === "stopped"
        ? await session.stack(config.maxRows).then(
            (found) => found.frames,
            () => [],
          )
        : [];
    const { shown, hidden } = visibleFrames(frames, config.hideInternalFrames);
    const children = panelChildren({
      state: session.state,
      headline: whereIs(session, shown[0], this.workspace),
      adapters: availability(config),
      frames: shown,
      hiddenFrames: hidden,
      breakpoints: session.breakpoints,
      tail: session.tail,
      workspace: this.workspace,
      notice: context.notice,
    });
    const delivery: ContributionDelivery = {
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
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: "debug",
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: context.notice === "" ? IDLE : context.notice },
        root: { ...root, children },
      },
    };
    const published = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    });
    const revision = (published as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    context.viewRevision = revision;
  }

  private async refreshPanel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.opened.has(scope.sessionId)) return;
    try {
      const context = this.context(scope);
      context.notice = "";
      await this.publish(occurrenceId, scope, context, config);
    } catch {
      // The call already happened; a stale panel must not turn its result into a failure.
    }
  }

  /** Runs a tool call. A refusal is an ordinary result, because a failed call reaches the model only as "denied". */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope).catch((error: unknown) => {
      throw new Refusal(`Cannot read the debugger settings: ${String(error)}`);
    });
    const session = this.session(scope);
    // A cancelled call must not leave the program running with nobody watching.
    const onAbort = () => void session.end();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const out = await runTool(tool, input, {
        session,
        config,
        workspace: this.workspace,
        remainingMs,
      });
      await this.refreshPanel(occurrenceId, scope, config);
      return toHostJson(out);
    } catch (error) {
      if (!(error instanceof DebugError)) throw error;
      await this.refreshPanel(occurrenceId, scope, config);
      return toHostJson(result(session, false, error.message));
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** `/debug`: shows the panel. */
  async command(occurrenceId: string, scope: PluginHostScope) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const context = this.context(scope);
    context.notice = "";
    this.opened.add(scope.sessionId);
    await this.publish(occurrenceId, scope, context, config);
    return { status: "shown" };
  }

  /** Panel buttons: the run controls and clearing a breakpoint. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    if (params.scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const { occurrenceId, nodeId, value, scope } = params;
    const config = await this.settings(occurrenceId, scope);
    const context = this.context(scope);
    const session = this.session(scope);
    const [verb, which = ""] = nodeId.split(":");
    const wait = config.timeoutSeconds * 1000;
    try {
      if (value.kind !== "press") context.notice = "Not changed: that action is not supported.";
      else if (verb === "ctl" && which === "stop") {
        context.notice = (await session.end())
          ? "Debugging stopped."
          : "Nothing was being debugged.";
      } else if (verb === "ctl" && which === "pause") {
        await session.pause(wait);
        context.notice = "Paused.";
      } else if (verb === "ctl" && ["continue", "over", "in", "out"].includes(which)) {
        await session.resume(
          { continue: "continue", over: "next", in: "stepIn", out: "stepOut" }[which] as "continue",
          wait,
        );
        context.notice = "";
      } else if (verb === "clear") {
        const [removed] = session.breakpoints.splice(Number(which), 1);
        if (removed) await session.sync(removed.file);
        context.notice = removed ? "Breakpoint cleared." : "That breakpoint is already gone.";
      } else context.notice = "Not changed: that action is not supported.";
    } catch (error) {
      if (!(error instanceof DebugError)) throw error;
      context.notice = error.message;
    }
    await this.publish(occurrenceId, scope, context, config);
    return {
      status: context.notice === "" ? whereIs(session, undefined, this.workspace) : context.notice,
    };
  }
}
