import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root } from "./declarations.ts";
import { Kernel, LANGUAGES, StartFailure, type Language } from "./kernel.ts";
import { launchFor } from "./launch.ts";
import { interactionsOf, LABEL, MAX_RECENT, panelChildren, type Recent } from "./panel.ts";
import { refused, saveImages, shape, type Saved } from "./result.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal before any code ran. */
export class Refusal extends Error {}

type Args = { readonly [key: string]: PluginHostJson };
const MAX_CODE = 40000;

interface Context {
  viewRevision: string;
  notice: string;
}
interface Session {
  readonly kernels: Record<Language, Kernel>;
  recent: Recent[];
}

const isLanguage = (value: unknown): value is Language =>
  value === "python" || value === "javascript";

/** Checks a tool call's arguments against what its schema allows. */
function checkedArguments(tool: string, input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  const allowed = tool === "eval.run" ? ["language", "code", "timeoutSeconds"] : ["language"];
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

export class EvalConsumer {
  private readonly sessions = new Map<string, Session>();
  private readonly contexts = new Map<string, Context>();
  /** Sessions whose person opened /eval: their panel follows the cells. */
  private readonly opened = new Set<string>();

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Ends every kernel at once; the plugin is exiting. */
  killAll(): void {
    for (const session of this.sessions.values())
      for (const kernel of Object.values(session.kernels)) kernel.kill();
  }

  private session(scope: PluginHostScope): Session {
    let session = this.sessions.get(scope.sessionId);
    if (!session) {
      session = {
        kernels: { python: new Kernel("python"), javascript: new Kernel("javascript") },
        recent: [],
      };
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
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
  ) {
    const session = this.session(scope);
    const children = panelChildren(
      LANGUAGES.map((language) => session.kernels[language].status()),
      session.recent,
      context.notice,
      config,
      this.clock(),
    );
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
          viewId: "eval",
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: context.notice === "" ? IDLE : context.notice },
        root: { ...root, children } as never,
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    context.viewRevision = revision;
  }

  /** Shows the panel again with what this call changed, if the person has it open. */
  private async refreshPanel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.opened.has(scope.sessionId)) return;
    try {
      const context = this.context(scope);
      context.notice = "";
      await this.publish(occurrenceId, scope, context, config);
    } catch {
      // The code already ran; a stale panel must not turn its result into a failure.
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
    const given =
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as Args)["language"]
        : undefined;
    const language = isLanguage(given) ? given : "";
    try {
      const args = checkedArguments(tool, input);
      return tool === "eval.reset"
        ? await this.reset(occurrenceId, scope, args)
        : await this.run(occurrenceId, scope, args, remainingMs, signal);
    } catch (error) {
      if (!(error instanceof Refusal || error instanceof StartFailure)) throw error;
      return tool === "eval.reset"
        ? { type: "eval", reset: [], summary: error.message }
        : refused(language, error.message);
    }
  }

  private async run(
    occurrenceId: string,
    scope: PluginHostScope,
    args: Args,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const { language, code, timeoutSeconds } = args;
    if (!isLanguage(language)) throw new Refusal('language must be "python" or "javascript"');
    if (typeof code !== "string" || code.trim() === "" || code.length > MAX_CODE)
      throw new Refusal(`code must be 1 to ${MAX_CODE} characters`);
    if (
      timeoutSeconds !== undefined &&
      (typeof timeoutSeconds !== "number" ||
        !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < 1 ||
        timeoutSeconds > 600)
    )
      throw new Refusal("timeoutSeconds must be a whole number from 1 to 600");
    const config = await this.settings(occurrenceId, scope).catch((error: unknown) => {
      throw new Refusal(`Cannot read the eval-kernel settings: ${String(error)}`);
    });
    const launch = launchFor(language, config, this.workspace);
    if ("problem" in launch) throw new Refusal(launch.problem);
    // The host owns the call's deadline; leave room to answer before it.
    const available = Math.max(1, Math.floor(remainingMs / 1000) - 2);
    const seconds = Math.min(
      timeoutSeconds ?? config.timeoutSeconds,
      config.maxTimeoutSeconds,
      available,
    );
    const session = this.session(scope);
    const result = await session.kernels[language].run({
      code,
      timeoutMs: seconds * 1000,
      maxOutputBytes: config.maxOutputBytes,
      maxRows: config.maxRows,
      maxColumns: config.maxColumns,
      launch,
      idleMs: config.idleMinutes * 60000,
      signal,
    });
    const images = result.displays.flatMap((item) => (item.kind === "image" ? [item.data] : []));
    let saved: Saved;
    try {
      saved = saveImages(this.workspace, config, language, result.cell, images);
    } catch (error) {
      saved = { paths: [], skipped: [`images (${String(error).slice(0, 120)})`] };
    }
    session.recent = [
      {
        at: this.clock(),
        language,
        cell: result.cell,
        preview: code.trim().split("\n")[0] ?? "",
        durationMs: result.durationMs,
        ok: result.ok,
      },
      ...session.recent,
    ].slice(0, MAX_RECENT);
    await this.refreshPanel(occurrenceId, scope, config);
    return shape(language, result, config, saved);
  }

  private async reset(
    occurrenceId: string,
    scope: PluginHostScope,
    args: Args,
  ): Promise<PluginHostJson> {
    const wanted = args["language"];
    if (wanted !== undefined && !isLanguage(wanted))
      throw new Refusal('language must be "python" or "javascript"');
    const session = this.session(scope);
    const stopped: Language[] = [];
    for (const language of wanted === undefined ? LANGUAGES : [wanted])
      if (await session.kernels[language].stop()) stopped.push(language);
    const config = await this.settings(occurrenceId, scope).catch(() => undefined);
    if (config) await this.refreshPanel(occurrenceId, scope, config);
    return {
      type: "eval",
      reset: stopped,
      summary:
        stopped.length === 0
          ? "No kernel was running; nothing to reset."
          : `Reset ${stopped.map((language) => LABEL[language]).join(" and ")}: variables are gone and the next cell starts fresh.`,
    };
  }

  /** `/eval`: shows the panel. */
  async command(occurrenceId: string, scope: PluginHostScope) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const context = this.context(scope);
    context.notice = "";
    this.opened.add(scope.sessionId);
    await this.publish(occurrenceId, scope, context, config);
    return { status: "shown" };
  }

  /** Panel actions: reset one kernel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    if (params.scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const { occurrenceId, nodeId, value, scope } = params;
    const config = await this.settings(occurrenceId, scope);
    const context = this.context(scope);
    const [verb, language] = nodeId.split(":");
    if (value.kind === "press" && verb === "reset" && isLanguage(language)) {
      const was = await this.session(scope).kernels[language].stop();
      context.notice = was
        ? `${LABEL[language]} reset: variables are gone.`
        : `${LABEL[language]} was not running.`;
    } else context.notice = "Not changed: that action is not supported.";
    await this.publish(occurrenceId, scope, context, config);
    return { status: context.notice };
  }
}
