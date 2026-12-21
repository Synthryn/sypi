import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  addressRequest,
} from "@synthryn/sypi/sdk/addresses";
import { listAddress, readAddress } from "./address.ts";
import { Github, type Repository } from "./api.ts";
import { repositoryOf, type ToolContext } from "./args.ts";
import { pullList, runList } from "./cards.ts";
import { SETUP, configuration, REPOSITORY, type Configuration } from "./config.ts";
import { GhAuth, ghTransport } from "./gh.ts";
import { checkoutPullRequest, currentBranch, originRepository } from "./git.ts";
import { GithubError, NoPullRequest, noDestination, type Transport } from "./http.ts";
import { ReadCache } from "./cache.ts";
import { record } from "./models.ts";
import { sendViaDestination, type Request } from "./network.ts";
import { publishPanel, type Context, type Pending, type WriteOutcome } from "./panel.ts";
import { greenStep } from "./green.ts";
import { pullChecks, readTool } from "./tools.ts";
import { Status } from "./status.ts";
import { WRITES, describeWrite } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;

interface Gateway {
  readonly mode: "gh" | "token";
  readonly transport: Transport;
}
type Json = PluginHostJson;
type Args = Readonly<Record<string, unknown>>;

export class GithubConsumer {
  private readonly contexts = new Map<string, Context>();
  private readonly auth = new GhAuth();
  private readonly cache = new ReadCache();
  private readonly status: Status | undefined;
  private serial = 0;
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly environment: { workspace: string },
    statusView?: { registrationId: string; revision: string },
  ) {
    this.status = statusView && new Status(request, instance, statusView);
  }

  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
  }
  private context(scope: PluginHostScope): Context {
    const key = this.key(scope);
    let context = this.contexts.get(key);
    if (!context) {
      context = {
        queue: Promise.resolve(),
        viewRevision: this.view.revision,
        status: "",
        cards: [],
        pending: new Map(),
      };
      this.contexts.set(key, context);
    }
    return context;
  }

  private async configure(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new GithubError("Admitted configuration revision mismatch");
    return configuration(captured.configuration);
  }

  /** The user's `gh` login when it is there (and allowed), else the stored token's destinations. */
  private async gateway(
    occurrenceId: string,
    config: Configuration,
    remainingMs: number,
    mode?: "gh" | "token",
  ): Promise<Gateway> {
    const gateway = await this.uncached(occurrenceId, config, remainingMs, mode);
    if (config.cache === undefined) return gateway;
    const scope = `${gateway.mode} ${config.host} ${config.baseUrl ?? ""}`;
    return { ...gateway, transport: this.cache.wrap(gateway.transport, config.cache, scope) };
  }
  private async uncached(
    occurrenceId: string,
    config: Configuration,
    remainingMs: number,
    mode?: "gh" | "token",
  ): Promise<Gateway> {
    const viaGh =
      (mode ?? config.auth) === "gh" ||
      ((mode ?? config.auth) === "auto" &&
        (await this.auth.state(config.ghCommand, config.host)) === "ready");
    if (viaGh)
      return {
        mode: "gh",
        transport: ghTransport(config.ghCommand, config.host, {
          timeoutMs: Math.min(remainingMs, config.timeoutSeconds * 1000),
        }),
      };
    if (!config.baseUrl || !config.read) throw new GithubError(SETUP);
    return {
      mode: "token",
      transport: (request) =>
        sendViaDestination(this.request, this.instance.instanceId, occurrenceId, config, request),
    };
  }

  private toolContext(config: Configuration, api: Github): ToolContext {
    const origin = originRepository(this.environment.workspace, config.host);
    return {
      api,
      fallback: config.repository ?? origin,
      origin,
      gitCommand: config.gitCommand,
      pageSize: config.pageSize,
      panelComments: config.panelComments,
      branch: currentBranch(this.environment.workspace),
    };
  }

  private publish(occurrenceId: string, scope: PluginHostScope, context: Context): Promise<void> {
    const run = context.queue.then(() =>
      publishPanel(this.request, this.instance, this.view, occurrenceId, scope, context),
    );
    context.queue = run.catch(() => undefined);
    return run;
  }

  /** Runs a tool or a slash command; the host has already admitted this occurrence. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<Json> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "pr" || handlerId === "runs" || handlerId === "green")
      return this.command(occurrenceId, scope, handlerId, input);
    const args = toolArguments(input);
    const config = await this.configure(occurrenceId, scope);
    const gateway = await this.gateway(occurrenceId, config, remainingMs);
    const ctx = this.toolContext(config, new Github(gateway.transport, config.logBytes));
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, ctx, config, gateway, remainingMs);
    if (handlerId === ADDRESS_CONTRIBUTION_ID)
      return { text: await readAddress(addressRequest(input), ctx) };
    if (handlerId === ADDRESS_LIST_CONTRIBUTION_ID) return listAddress(ctx);
    const result = await readTool(handlerId, args, ctx);
    if (result.card) {
      const context = this.context(scope);
      context.cards = [result.card];
      // The panel card is a convenience; the tool result is what the model needs.
      await this.status?.show(occurrenceId, scope, result.status).catch(() => undefined);
      await this.publish(occurrenceId, scope, context).catch(() => undefined);
    }
    return result.output as Json;
  }

  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    name: "pr" | "runs" | "green",
    input: PluginHostJson,
  ): Promise<Json> {
    const text = record(record(input)["arguments"])["text"];
    if (text !== undefined && text !== null && (typeof text !== "string" || text.length > 256))
      throw new Error(
        `Use /${name === "pr" ? "pr" : name} [owner/name] ${name === "runs" ? "[run id]" : "[number]"}`,
      );
    const context = this.context(scope);
    context.cards = [];
    context.intent = undefined;
    try {
      const config = await this.configure(occurrenceId, scope);
      const gateway = await this.gateway(occurrenceId, config, 60000);
      const api = new Github(gateway.transport, config.logBytes);
      const ctx = this.toolContext(config, api);
      const words = (typeof text === "string" ? text : "").split(/\s+/u).filter((word) => word);
      const named = words.find((word) => REPOSITORY.test(word));
      const id = words.map((word) => /^#?(\d+)$/u.exec(word)?.[1]).find((word) => word);
      const repository = repositoryOf(named ? { repository: named } : {}, ctx.fallback);
      context.status = repository;
      if (name === "green") {
        const { number, checks } = await pullChecks(
          id ? { number: Number(id) } : {},
          ctx,
          repository,
        );
        const step = greenStep(number, checks);
        context.status = `${repository}  ·  ${step.status}`;
        context.intent = step.fix;
      } else if (name === "runs") {
        const found = id
          ? await readTool("github.run.view", { repository, runId: Number(id) }, ctx)
          : undefined;
        if (found?.card) context.cards = [found.card];
        else {
          const list = await api.runs(repository, {}, { limit: 8, page: 1 });
          context.cards = [runList(list.items, list.truncated)];
        }
      } else {
        const found = await this.currentPull(repository, id, ctx, context);
        await this.status?.show(occurrenceId, scope, found?.status).catch(() => undefined);
        if (found?.card) context.cards = [found.card];
        else {
          const list = await api.pulls(repository, "open", { limit: 5, page: 1 });
          context.cards = [pullList(list.items, list.truncated, "Open pull requests")];
        }
      }
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status };
  }

  /** The named pull request, or the workspace branch's; `undefined` when the branch has none. */
  private async currentPull(
    repository: Repository,
    id: string | undefined,
    ctx: ToolContext,
    context: Context,
  ) {
    if (id) return readTool("github.pr.view", { repository, number: Number(id) }, ctx);
    if (ctx.branch === undefined) return undefined;
    try {
      const found = await readTool("github.pr.view", { repository }, ctx);
      context.status = `${repository}  ·  ${ctx.branch}`;
      return found;
    } catch (error) {
      if (error instanceof NoPullRequest) {
        context.status = `${repository}  ·  no open pull request for ${ctx.branch}`;
        return undefined;
      }
      throw error;
    }
  }

  /** Writes only ever leave this process from `action`, after the user pressed Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    ctx: ToolContext,
    config: Configuration,
    gateway: Gateway,
    remainingMs: number,
  ): Promise<Json> {
    const repository = repositoryOf(args, ctx.fallback);
    const staged = await describeWrite(tool, args, repository, ctx);
    if (gateway.mode === "token")
      for (const step of staged.steps) {
        if (step.kind !== "http") continue;
        const url = new URL(`${config.baseUrl}${step.path}`).href;
        if (!config.writes.some((e) => e.method === step.method && new URL(e.url).href === url))
          throw new GithubError(noDestination(step.method, url));
      }
    const context = this.context(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // POST that Post triggers. Nothing is sent unless the user presses Post before the deadline.
    const decided = new Promise<WriteOutcome>((resolve) => {
      context.pending.set(id, { ...staged, config, mode: gateway.mode, decide: resolve });
    });
    await this.publish(occurrenceId, scope, context);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<WriteOutcome>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            status: "expired",
            message: "The user did not answer in time; nothing was sent.",
          }),
        Math.max(0, remainingMs - APPROVAL_MARGIN_MS),
      );
    });
    const outcome = await Promise.race([decided, expired]);
    clearTimeout(timer);
    if (outcome.status === "expired" && context.pending.delete(id)) {
      context.status = `Expired: ${staged.action}. Nothing was sent.`;
      await this.publish(occurrenceId, scope, context).catch(() => undefined);
    }
    return {
      status: outcome.status,
      action: staged.action,
      repository,
      target: staged.target,
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }

  /** The approval: Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const occurrenceId = params.occurrenceId;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Nothing to approve");
    if (params.value.kind !== "press") throw new Error("Unsupported GitHub action");
    const match = /^(approve|discard)-(w\d+)$/u.exec(params.nodeId);
    const pending = match?.[2] ? context.pending.get(match[2]) : undefined;
    if (!match?.[2] || !pending) throw new Error("Unsupported GitHub action");
    context.pending.delete(match[2]);
    let outcome: WriteOutcome;
    if (match[1] === "discard")
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else outcome = await this.perform(occurrenceId, pending);
    const label = {
      posted: "Done",
      discarded: "Discarded",
      failed: "Not confirmed",
      expired: "Expired",
    }[outcome.status];
    context.status = `${label}: ${pending.action} (${outcome.message})`;
    try {
      await this.publish(occurrenceId, params.scope, context);
    } finally {
      pending.decide(outcome);
    }
    return { status: context.status };
  }

  /** Runs the previewed steps in order; the first failure stops the rest and says what already happened. */
  private async perform(occurrenceId: string, pending: Pending): Promise<WriteOutcome> {
    const done: string[] = [];
    try {
      for (const step of pending.steps) {
        if (step.kind === "checkout") {
          const origin = originRepository(this.environment.workspace, pending.config.host);
          if (origin !== step.repository)
            throw new GithubError(
              `This checkout's origin is now ${origin ?? "not on the configured GitHub host"}, not ${step.repository}; nothing was run.`,
            );
          done.push(
            ...(await checkoutPullRequest(
              pending.config.gitCommand,
              step.number,
              this.environment.workspace,
              pending.config.timeoutSeconds * 1000,
            )),
          );
        } else {
          const gateway = await this.gateway(occurrenceId, pending.config, 60000, pending.mode);
          const sent = await new Github(gateway.transport).post(
            step.path,
            step.payload,
            step.method,
          );
          done.push(`HTTP ${sent.status}${sent.url ? ` ${sent.url}` : ""}`);
        }
      }
      return { status: "posted", message: done.join("; ") };
    } catch (error) {
      return {
        status: "failed",
        message: `Not confirmed: ${error instanceof Error ? error.message : String(error)}${done.length > 0 ? ` (already done: ${done.join("; ")})` : ""}`,
      };
    }
  }
}

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new GithubError("Invalid input");
  return input as Args;
}
