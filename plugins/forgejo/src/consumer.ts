import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ContributionDelivery, ContributionDescriptor } from "sypi/sdk/contributions";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import {
  Forgejo,
  ForgejoError,
  type HttpRequest,
  type HttpResponse,
  type Repository,
} from "./api.ts";
import { clip, pullList, runList, type Node } from "./cards.ts";
import {
  SETUP,
  configuration,
  REPOSITORY,
  type Configuration,
  type Destination,
} from "./config.ts";
import { currentBranch, originRepository } from "./git.ts";
import { record } from "./models.ts";
import { readTool, repositoryOf } from "./tools.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
const handler = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
export const actionHandler = handler("forgejo-action");
const IDLE = "Use /pr [number] or /runs to see Forgejo pull requests and Actions runs.";
const root = {
  kind: "group" as const,
  nodeId: "forgejo",
  label: "Forgejo",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "pr",
    name: "pr",
    description: "Show a Forgejo pull request card: /pr [number]",
    handler: handler("pr"),
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "command",
    contributionId: "runs",
    name: "runs",
    description: "Show recent Forgejo Actions runs: /runs [run id]",
    handler: handler("runs"),
    placement: { surface: "command-palette", position: 1 },
  },
  {
    kind: "view",
    contributionId: "forgejo-view",
    viewId: "forgejo",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const WRITES = ["forgejo.pr.comment", "forgejo.issue.comment", "forgejo.pr.create"];

interface Pending {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  readonly url: string;
  readonly payload: Record<string, unknown>;
  readonly config: Configuration;
  /** Settles the waiting tool call once the user chose. */
  readonly decide: (outcome: WriteOutcome) => void;
}
export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
interface Context {
  /** Publishes one at a time: each needs the revision the previous one produced. */
  queue: Promise<unknown>;
  viewRevision: string;
  status: string;
  cards: Node[];
  pending: Map<string, Pending>;
}
type Json = PluginHostJson;
type Args = Readonly<Record<string, unknown>>;

export class ForgejoConsumer {
  private readonly contexts = new Map<string, Context>();
  private serial = 0;
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly environment: { workspace: string },
  ) {}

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
      throw new ForgejoError("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (!config) throw new ForgejoError(SETUP);
    return config;
  }

  private async send(
    occurrenceId: string,
    destination: Destination,
    request: HttpRequest,
  ): Promise<HttpResponse> {
    const effect: PluginHostEffectSpec = {
      kind: "network.request",
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.body,
    };
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 10000,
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
      throw new ForgejoError(
        `Network ${result.status}${result.status === "failed" && request.method === "POST" ? "; the request may have been delivered, check Forgejo before retrying" : ""}`,
        request.method === "POST" && (result.status === "failed" || result.status === "unknown")
          ? "unknown"
          : "none",
      );
    const value = record(result.value);
    const status = value["statusCode"];
    if (typeof status !== "number")
      throw new ForgejoError(
        "Invalid network response",
        request.method === "POST" ? "unknown" : "none",
      );
    return {
      status,
      body: typeof value["body"] === "string" ? value["body"] : "",
      truncated: value["truncated"] === true,
      ...(typeof value["bodyWithheld"] === "string" ? { withheld: value["bodyWithheld"] } : {}),
    };
  }

  private api(occurrenceId: string, config: Configuration): Forgejo {
    return new Forgejo(config.baseUrl, (request) => {
      const destination =
        request.method === "GET"
          ? config.read
          : config.writes.find((entry) => new URL(entry.url).href === request.url);
      if (!destination)
        throw new ForgejoError(
          `No POST destination is configured for ${request.url}. Create a POST destination for exactly this URL and list it under "writes" in the package settings.`,
        );
      return this.send(occurrenceId, destination, request);
    });
  }

  private publish(occurrenceId: string, scope: PluginHostScope, context: Context): Promise<void> {
    const run = context.queue.then(() => this.publishNow(occurrenceId, scope, context));
    context.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const pending = [...context.pending.entries()];
    const children: Node[] = [
      ...(context.status === ""
        ? []
        : [{ kind: "text" as const, nodeId: "status", text: context.status }]),
      ...context.cards,
      ...pending.map(
        ([id, entry]): Node => ({
          kind: "group",
          nodeId: `write-${id}`,
          label: `Approve: ${clip(entry.action, 200)}`,
          children: [
            { kind: "text", nodeId: `write-${id}-target`, text: entry.target },
            { kind: "text", nodeId: `write-${id}-preview`, text: entry.preview },
            { kind: "button", nodeId: `approve-${id}`, label: "Post" },
            { kind: "button", nodeId: `discard-${id}`, label: "Discard" },
          ],
        }),
      ),
    ];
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
          viewId: "forgejo",
          viewRevision: randomUUID(),
        },
        requiredInteractions: pending.length > 0 ? ["group", "text", "button"] : ["group", "text"],
        fallback: { kind: "text", text: context.status || IDLE },
        root: { ...root, children },
      },
    };
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect: {
        kind: "presentation.publish",
        registrationId: this.view.registrationId,
        expectedRevision: context.viewRevision,
        delivery,
      },
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new ForgejoError(`presentation.publish: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    context.viewRevision = revision;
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
    if (handlerId === "pr" || handlerId === "runs")
      return this.command(occurrenceId, scope, handlerId, input);
    const args = toolArguments(input);
    const config = await this.configure(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const fallback =
      config.repository ?? originRepository(this.environment.workspace, config.baseUrl);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, api, config, fallback, remainingMs);
    const result = await readTool(handlerId, args, api, fallback);
    if (result.card) {
      const context = this.context(scope);
      context.cards = [result.card];
      // The panel card is a convenience; the tool result is what the model needs.
      await this.publish(occurrenceId, scope, context).catch(() => undefined);
    }
    return result.output as Json;
  }

  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    name: "pr" | "runs",
    input: PluginHostJson,
  ): Promise<Json> {
    const text = record(record(input)["arguments"])["text"];
    if (text !== undefined && text !== null && (typeof text !== "string" || text.length > 256))
      throw new Error(
        `Use /${name === "pr" ? "pr [owner/name] [number]" : "runs [owner/name] [run id]"}`,
      );
    const context = this.context(scope);
    context.cards = [];
    try {
      const config = await this.configure(occurrenceId, scope);
      const api = this.api(occurrenceId, config);
      const fallback =
        config.repository ?? originRepository(this.environment.workspace, config.baseUrl);
      const words = (typeof text === "string" ? text : "").split(/\s+/u).filter((word) => word);
      const named = words.find((word) => REPOSITORY.test(word));
      const id = words.map((word) => /^#?(\d+)$/u.exec(word)?.[1]).find((word) => word);
      const repository = repositoryOf(named ? { repository: named } : {}, fallback);
      const found = id ? { [name === "pr" ? "number" : "runId"]: Number(id) } : undefined;
      const result = found
        ? await readTool(
            name === "pr" ? "forgejo.pr.view" : "forgejo.run.view",
            { repository, ...found },
            api,
            fallback,
          )
        : undefined;
      if (result?.card) context.cards = [result.card];
      else if (name === "pr") {
        const list = await api.pulls(repository, "open", { limit: 5, page: 1 });
        context.cards = [pullList(list.items, list.truncated)];
      } else {
        const list = await api.runs(repository, undefined, { limit: 8, page: 1 });
        context.cards = [runList(list.items, list.truncated)];
      }
      context.status = repository;
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status };
  }

  /** Writes only ever leave this process from `action`, after the user pressed Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Forgejo,
    config: Configuration,
    fallback: string | undefined,
    remainingMs: number,
  ): Promise<Json> {
    const repository = repositoryOf(args, fallback);
    const staged = await this.describeWrite(tool, args, repository, api);
    const url = new URL(staged.url).href;
    if (!config.writes.some((entry) => new URL(entry.url).href === url))
      throw new ForgejoError(
        `No POST destination is configured for ${url}. Create a POST destination for exactly this URL and list it under "writes" in the package settings.`,
      );
    const context = this.context(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // POST that Post triggers. Nothing is sent unless the user presses Post before the deadline.
    const decided = new Promise<WriteOutcome>((resolve) => {
      context.pending.set(id, { ...staged, url, config, decide: resolve });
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

  private async describeWrite(
    tool: string,
    args: Args,
    repository: Repository,
    api: Forgejo,
  ): Promise<Omit<Pending, "config" | "decide">> {
    if (tool === "forgejo.pr.create") {
      const head =
        typeof args["head"] === "string" ? args["head"] : currentBranch(this.environment.workspace);
      if (!head)
        throw new ForgejoError("No head branch: the workspace is not on a branch; pass head.");
      const base =
        typeof args["base"] === "string"
          ? args["base"]
          : (await api.repository(repository)).repo.defaultBranch;
      if (!base) throw new ForgejoError("The default branch is unknown; pass base.");
      if (typeof args["title"] !== "string" || args["title"] === "")
        throw new ForgejoError("title is required");
      const body = typeof args["body"] === "string" ? args["body"] : "";
      return {
        action: "Create pull request",
        target: `${repository}: ${head} → ${base}`,
        preview: `${args["title"]}${body ? `\n\n${body}` : ""}`,
        url: api.apiUrl(repository, "/pulls"),
        payload: { title: args["title"], head, base, body },
      };
    }
    const number = args["number"];
    if (!Number.isSafeInteger(number) || (number as number) < 1)
      throw new ForgejoError("number must be a positive integer");
    if (typeof args["body"] !== "string" || args["body"] === "")
      throw new ForgejoError("body is required");
    const kind = tool === "forgejo.pr.comment" ? "pull request" : "issue";
    return {
      action: `Comment on ${kind} #${number as number}`,
      target: `${repository}#${number as number}`,
      preview: args["body"],
      // Forgejo posts pull request comments through the issue endpoint.
      url: api.apiUrl(repository, `/issues/${number as number}/comments`),
      payload: { body: args["body"] },
    };
  }

  /** The approval: Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const occurrenceId = params.occurrenceId;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Nothing to approve");
    if (params.value.kind !== "press") throw new Error("Unsupported Forgejo action");
    const match = /^(approve|discard)-(w\d+)$/u.exec(params.nodeId);
    const pending = match?.[2] ? context.pending.get(match[2]) : undefined;
    if (!match?.[2] || !pending) throw new Error("Unsupported Forgejo action");
    context.pending.delete(match[2]);
    let outcome: WriteOutcome;
    if (match[1] === "discard")
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const api = this.api(occurrenceId, pending.config);
        const done = await api.post(pending.url, pending.payload);
        outcome = {
          status: "posted",
          message: `HTTP ${done.status}${done.url ? ` ${done.url}` : ""}`,
        };
      } catch (error) {
        outcome = {
          status: "failed",
          message: `Not confirmed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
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
}

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ForgejoError("Invalid input");
  return input as Args;
}
