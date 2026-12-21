import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clip,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { type Card } from "./card.ts";
import { pins, run } from "./cli.ts";
import { PROVIDERS, type Configuration, type Provider } from "./config.ts";
import { Host, type Request } from "./host.ts";
import { Identities } from "./identity.ts";
import { panelChildren, type View } from "./panel.ts";
import { Publisher, type Registration } from "./publish.ts";
import { KINDS, type Kind } from "./shapes.ts";
import {
  change,
  describe,
  detected,
  items,
  list,
  logs,
  providerOf,
  query,
  whoami,
  type Call,
} from "./tools.ts";

export type { Request };

const TOOLS: Record<string, (call: Call, input: unknown) => Promise<Card>> = {
  "cloud.whoami": whoami,
  "cloud.list": list,
  "cloud.describe": describe,
  "cloud.logs": logs,
  "cloud.query": query,
  "cloud.run": change,
};
export const USAGE =
  "Use /cloud, /cloud <aws|gcloud|az> or /cloud <instances|functions|buckets|databases>";

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  provider: Provider | undefined;
  account: string | undefined;
  kind: Kind;
  notice: string;
  detail: View["detail"];
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Consumer {
  private readonly host: Host;
  private readonly publisher: Publisher;
  private readonly sessions = new Map<string, Session>();
  private readonly identities: Identities;
  /** The run each session last sent a model request in. */
  private readonly runs = new Map<string, string>();

  constructor(
    instance: PluginHostInstance,
    request: Request,
    registrations: { readonly panel: Registration; readonly status: Registration },
    now: () => number = Date.now,
  ) {
    this.host = new Host(instance, request);
    this.publisher = new Publisher(this.host, registrations);
    this.identities = new Identities(now);
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        provider: undefined,
        account: undefined,
        kind: "instances",
        notice: "",
        detail: undefined,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private call(config: Configuration, signal?: AbortSignal): Call {
    return { config, signal, identities: this.identities };
  }

  /** The status line segment: the account the next call would act as, toned when it is production. */
  private async status(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    let shown = "";
    let danger = false;
    if (config.statusSegment) {
      try {
        const session = this.session(scope);
        const provider = session.provider ?? providerOf(config, undefined);
        const { identity } = await this.identities.target(config, provider, {}, undefined);
        shown = clip(
          config.statusFormat
            .replaceAll("{provider}", provider)
            .replaceAll("{account}", identity.label)
            .replaceAll("{region}", identity.region),
          120,
        );
        danger = identity.production && config.statusTone;
      } catch {
        // No client or not signed in: the segment hides rather than shows a stale one.
      }
    }
    await this.publisher.status(occurrenceId, scope, shown, danger ? "danger" : "neutral");
  }

  /** `message.committed` keeps the status line current. */
  async observe(params: PluginHostMethodMap["plugin.observe"]["params"]) {
    const { event } = params;
    if (event.phase !== "message.committed" || event.context.kind !== "operation") return;
    const { scope } = event.context;
    await this.status(
      params.occurrenceId,
      scope,
      await this.host.settings(params.occurrenceId, scope),
    );
  }

  /** `model.before_request`: each request after a run's first refreshes the status (the first follows `message.committed`). */
  async hook(occurrenceId: string, input: PluginTransformInput) {
    try {
      const { scope } = input;
      const seen = this.runs.get(scope.sessionId);
      this.runs.set(scope.sessionId, scope.runId);
      if (seen === scope.runId)
        await this.status(occurrenceId, scope, await this.host.settings(occurrenceId, scope));
    } catch (error) {
      process.stderr.write(`cloud: ${String(error).slice(0, 300)}\n`);
    }
    return { status: "unchanged" } as const;
  }

  /** A model tool call. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    signal: AbortSignal | undefined,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const handler = TOOLS[tool];
    if (!handler) throw new Error("Unknown handler");
    const config = await this.host.settings(occurrenceId, scope);
    return toHostJson(await handler(this.call(config, signal), input));
  }

  /** The profiles, projects or subscriptions the client knows, for the panel's choice. */
  private async accounts(call: Call, provider: Provider): Promise<string[]> {
    const where = {
      provider,
      account: undefined,
      region: undefined,
      configuration: pins(call.config, provider).configuration || undefined,
    };
    const args = {
      aws: ["configure", "list-profiles"],
      gcloud: ["projects", "list", "--format=json", "--limit=31"],
      az: ["account", "list", "--output", "json"],
    }[provider];
    const { stdout } = await run(call.config, where, args, { signal: undefined });
    if (provider === "aws")
      return stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const field = provider === "gcloud" ? "projectId" : "name";
    const listed: unknown = JSON.parse(stdout || "[]");
    if (!Array.isArray(listed)) return [];
    return listed.flatMap((entry: unknown) => {
      const name: unknown =
        typeof entry === "object" && entry !== null ? Reflect.get(entry, field) : undefined;
      return typeof name === "string" ? [name] : [];
    });
  }

  /** The panel's view for the session's choices; a failure becomes a notice, not an exception. */
  private async build(config: Configuration, session: Session): Promise<View> {
    const call = this.call(config);
    const providers = detected(config);
    const provider =
      session.provider !== undefined && providers.includes(session.provider)
        ? session.provider
        : (providers.find((id) => id === config.provider) ?? providers[0]);
    const base: View = {
      notice: session.notice,
      provider,
      providers,
      label: "",
      region: "",
      production: false,
      pinned: false,
      accounts: [],
      kind: session.kind,
      grid: undefined,
      detail: session.detail,
    };
    if (provider === undefined)
      return {
        ...base,
        notice:
          "No cloud client found: install aws, gcloud or az, or set its path in the package settings.",
      };
    const pinned = pins(config, provider).account !== "";
    const args = pinned || session.account === undefined ? {} : { account: session.account };
    let accountsFailed = "";
    const [target, names, grid] = await Promise.all([
      this.identities.target(config, provider, args, undefined),
      pinned
        ? []
        : this.accounts(call, provider).catch((error: unknown) => {
            accountsFailed = `Accounts could not be listed: ${message(error)}`;
            return [];
          }),
      items(call, provider, session.kind, args).catch((error: unknown) => message(error)),
    ]);
    const shape = typeof grid === "string" ? undefined : grid.shape;
    return {
      ...base,
      notice: [session.notice, typeof grid === "string" ? grid : "", accountsFailed]
        .filter(Boolean)
        .join("\n"),
      label: target.identity.label,
      region: target.identity.region,
      production: target.identity.production,
      pinned,
      accounts: names,
      grid:
        typeof grid === "string" || shape === undefined
          ? undefined
          : { columns: [...shape.columns], rows: grid.found.map(shape.row) },
    };
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    let view: View;
    try {
      view = await this.build(config, session);
    } catch (error) {
      view = {
        notice: message(error),
        provider: session.provider,
        providers: detected(config),
        label: "",
        region: "",
        production: false,
        pinned: false,
        accounts: [],
        kind: session.kind,
        grid: undefined,
        detail: session.detail,
      };
    }
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config),
      view.notice || "Cloud",
    );
    await this.status(occurrenceId, scope, config);
    return { status: clip(view.notice || "shown", 256) };
  }

  /** `/cloud`: the panel; words pick the provider (aws, gcloud, az) and the resource kind. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 200)
    )
      throw new Error(USAGE);
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    for (const word of (typeof argument === "string" ? argument : "")
      .trim()
      .split(/\s+/u)
      .filter(Boolean)) {
      if ((PROVIDERS as readonly string[]).includes(word)) {
        session.provider = word as Provider;
        session.account = undefined;
        session.detail = undefined;
      } else if ((KINDS as readonly string[]).includes(word)) session.kind = word as Kind;
      else throw new Error(USAGE);
    }
    return this.show(occurrenceId, scope, config);
  }

  /** A typed name (describe) or `name [since]` (logs) in the panel. */
  private async detailOf(
    config: Configuration,
    session: Session,
    tool: "describe" | "logs",
    said: string,
  ) {
    const [name = "", since] = said.trim().split(/\s+/u);
    try {
      const provider = session.provider ?? providerOf(config, undefined);
      const common = {
        provider,
        ...(session.account === undefined || pins(config, provider).account !== ""
          ? {}
          : { account: session.account }),
      };
      const card =
        tool === "describe"
          ? await describe(this.call(config), { ...common, kind: session.kind, name })
          : await logs(this.call(config), {
              ...common,
              service: name,
              ...(since === undefined ? {} : { since }),
            });
      session.detail = { title: card.summary, text: card.text };
    } catch (error) {
      session.detail = undefined;
      session.notice = message(error);
    }
  }

  /** A choice, a typed name or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    if (value.kind === "choice" && nodeId === "provider") {
      if ((PROVIDERS as readonly string[]).includes(value.optionId))
        session.provider = value.optionId as Provider;
      session.account = undefined;
      session.detail = undefined;
    } else if (value.kind === "choice" && nodeId === "account") session.account = value.optionId;
    else if (value.kind === "choice" && nodeId === "kind") {
      if ((KINDS as readonly string[]).includes(value.optionId))
        session.kind = value.optionId as Kind;
    } else if (value.kind === "input" && (nodeId === "describe" || nodeId === "logs")) {
      if (value.text.trim() === "") session.detail = undefined;
      else await this.detailOf(config, session, nodeId, value.text);
    } else if (value.kind !== "press")
      session.notice = "Not changed: that action is not supported.";
    else if (nodeId !== "refresh") session.notice = "That action is no longer available.";
    return this.show(occurrenceId, scope, config);
  }
}
