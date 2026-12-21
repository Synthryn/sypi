import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import { createBridge, noSpend, spendLine, type EffectResult, type Spend } from "./bridges.ts";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root } from "./declarations.ts";
import { Kernel, LANGUAGES, StartFailure, type CellResult, type Language } from "./kernel.ts";
import { launchFor } from "./launch.ts";
import { interactionsOf, LABEL, MAX_RECENT, panelChildren, type Recent } from "./panel.ts";
import { refused, saveImages, shape, type Saved } from "./result.ts";

/** What the person is told about a background cell's end (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}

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
/** A cell started with `background: true`: its result waits here until `eval.result` asks. */
interface Background {
  readonly language: Language;
  result?: Json;
}
interface Session {
  readonly kernels: Record<Language, Kernel>;
  recent: Recent[];
  /** What this session's bridge calls have used so far. */
  readonly spend: Spend;
  readonly background: Map<string, Background>;
}
type Json = PluginHostJson;

const isLanguage = (value: unknown): value is Language =>
  value === "python" || value === "javascript";

/** Checks a tool call's arguments against what its schema allows. */
function checkedArguments(tool: string, input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  const allowed =
    tool === "eval.run"
      ? ["language", "code", "timeoutSeconds", "background"]
      : tool === "eval.result"
        ? ["handle"]
        : ["language"];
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

  private notify: ((report: JobReport) => void) | undefined;
  /** Where background cells report their end. */
  attachHost(notify: (report: JobReport) => void): void {
    this.notify = notify;
  }

  /** The Jobs tray's stop for a background cell: its kernel is stopped. */
  stopFromHost(jobId: string): void {
    for (const session of this.sessions.values())
      for (const [handle, job] of session.background)
        if (handle === jobId && !job.result) void session.kernels[job.language].stop();
  }

  /** Ends every kernel at once; the plugin is exiting. */
  killAll(): void {
    for (const session of this.sessions.values())
      for (const kernel of Object.values(session.kernels)) kernel.kill();
  }

  private session(scope: PluginHostScope): Session {
    let session = this.sessions.get(scope.sessionId);
    if (!session) {
      session = {
        kernels: {
          python: new Kernel("python"),
          javascript: new Kernel("javascript"),
        },
        recent: [],
        spend: noSpend(),
        background: new Map(),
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

  /** Runs one effect as a bridge call; a refusal comes back as a result, not an error. */
  private async attempt(
    occurrenceId: string,
    effect: PluginHostEffectSpec,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<EffectResult> {
    const stop = new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(new Error("Cancelled"));
      signal?.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true });
    });
    // A cancelled cell stops waiting for the host and starts no further effect.
    const steps = async (): Promise<EffectResult> => {
      const admitted = await this.request("host.effect.admit", {
        instanceId: this.instance.instanceId,
        occurrenceId,
        remainingMs,
        effect,
      });
      if (signal?.aborted) throw new Error("Cancelled");
      return this.request("host.effect.execute", {
        instanceId: this.instance.instanceId,
        occurrenceId,
        actionId: admitted.actionId,
        actionRevision: admitted.actionRevision,
        remainingMs: Math.min(admitted.remainingMs, remainingMs),
      });
    };
    const done = steps();
    done.catch(() => undefined);
    return signal ? Promise.race([done, stop]) : done;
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
        fallback: {
          kind: "text",
          text: context.notice === "" ? IDLE : context.notice,
        },
        root: { ...root, children },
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
        : tool === "eval.result"
          ? this.result(scope, args)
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
    const { language, code, timeoutSeconds, background } = args;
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
    if (background !== undefined && typeof background !== "boolean")
      throw new Refusal("background must be true or false");
    const config = await this.settings(occurrenceId, scope).catch((error: unknown) => {
      throw new Refusal(`Cannot read the eval-kernel settings: ${String(error)}`);
    });
    const launch = launchFor(language, config, this.workspace);
    if ("problem" in launch) throw new Refusal(launch.problem);
    const session = this.session(scope);
    if (background === true)
      return this.startBackground(
        occurrenceId,
        session,
        language,
        code,
        config,
        launch,
        timeoutSeconds,
      );
    // The host owns the call's deadline; leave room to answer before it.
    const available = Math.max(1, Math.floor(remainingMs / 1000) - 2);
    const seconds = Math.min(
      timeoutSeconds ?? config.timeoutSeconds,
      config.maxTimeoutSeconds,
      available,
    );
    const callSpend = noSpend();
    const ends = this.clock() + seconds * 1000;
    const bridge = createBridge(
      config,
      (effect, abort) =>
        this.attempt(occurrenceId, effect, Math.max(1000, ends - this.clock()), abort),
      scope.runId,
      callSpend,
    );
    let result: CellResult;
    try {
      result = await session.kernels[language].run({
        code,
        timeoutMs: seconds * 1000,
        maxOutputBytes: config.maxOutputBytes,
        maxRows: config.maxRows,
        maxColumns: config.maxColumns,
        launch,
        idleMs: config.idleMinutes * 60000,
        bridge: bridge.ops.length > 0 ? bridge : undefined,
        signal,
      });
    } finally {
      // Cancelled calls cancel their children; that must happen while this occurrence is open.
      await bridge.settled();
    }
    for (const key of Object.keys(callSpend) as (keyof Spend)[])
      session.spend[key] += callSpend[key];
    const shaped = this.finish(session, language, code, result, config, [
      spendLine(callSpend, session.spend),
    ]);
    await this.refreshPanel(occurrenceId, scope, config);
    return shaped;
  }

  /** Records a finished cell and shapes what the model gets back. */
  private finish(
    session: Session,
    language: Language,
    code: string,
    result: CellResult,
    config: Configuration,
    notes: readonly string[],
  ): Json {
    const images = result.displays.flatMap((item) => (item.kind === "image" ? [item.data] : []));
    let saved: Saved;
    try {
      saved = saveImages(this.workspace, config, language, result.cell, images);
    } catch (error) {
      saved = {
        paths: [],
        skipped: [`images (${String(error).slice(0, 120)})`],
      };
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
    return shape(
      language,
      result,
      config,
      saved,
      notes.filter((note) => note !== ""),
    );
  }

  /** Starts a cell and answers at once with a handle; bridges stay closed, because no call is open to admit them. */
  private async startBackground(
    occurrenceId: string,
    session: Session,
    language: Language,
    code: string,
    config: Configuration,
    launch: Exclude<ReturnType<typeof launchFor>, { problem: string }>,
    timeoutSeconds: PluginHostJson | undefined,
  ): Promise<Json> {
    const handle = `eval-bg-${randomUUID()}`;
    const registered = await this.attempt(
      occurrenceId,
      {
        kind: "job.register",
        jobId: handle,
        title: `${LABEL[language]} cell (background)`,
        stoppable: true,
      },
      5000,
    ).catch(() => undefined);
    const seconds = Math.min(
      typeof timeoutSeconds === "number" ? timeoutSeconds : config.maxTimeoutSeconds,
      config.maxTimeoutSeconds,
    );
    const job: Background = { language };
    session.background.set(handle, job);
    const report = (update: Omit<JobReport, "jobId">) => {
      if (registered?.status === "completed") this.notify?.({ jobId: handle, ...update });
    };
    void session.kernels[language]
      .run({
        code,
        timeoutMs: seconds * 1000,
        maxOutputBytes: config.maxOutputBytes,
        maxRows: config.maxRows,
        maxColumns: config.maxColumns,
        launch,
        idleMs: config.idleMinutes * 60000,
      })
      .then((result) => {
        const shaped = this.finish(session, language, code, result, config, []);
        job.result = shaped;
        const summary =
          shaped !== null &&
          typeof shaped === "object" &&
          "summary" in shaped &&
          typeof shaped["summary"] === "string"
            ? shaped["summary"]
            : "";
        report({
          append: `${summary}\n`,
          status: result.ok ? "exited" : result.timedOut ? "timed_out" : "failed",
          exitCode: result.ok ? 0 : 1,
        });
        return undefined;
      })
      .catch((error: unknown) => {
        job.result = refused(language, String(error).slice(0, 300));
        report({
          append: `${String(error).slice(0, 300)}\n`,
          status: "failed",
          exitCode: 1,
        });
      });
    return {
      ...refused(language, ""),
      refused: false,
      ok: true,
      summary: `Started in the background as ${handle}; read the result with eval.result {"handle": "${handle}"}. It runs after this call ends, so it cannot call tools, agents or models.`,
    };
  }

  /** `eval.result`: what a background cell has produced so far. */
  private result(scope: PluginHostScope, args: Args): Json {
    const handle = args["handle"];
    const job = typeof handle === "string" ? this.session(scope).background.get(handle) : undefined;
    if (!job || typeof handle !== "string")
      throw new Refusal("No such background cell in this session.");
    return (
      job.result ?? {
        ...refused(job.language, ""),
        refused: false,
        summary: `${handle} is still running; ask again later.`,
      }
    );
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
