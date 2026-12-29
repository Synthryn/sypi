import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clip,
  confirmDialog,
  expectDialogValue,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { MAX_ROWS, type Card } from "./card.ts";
import type { Configuration } from "./config.ts";
import { Host, type Request } from "./host.ts";
import { resolve } from "./kubectl.ts";
import { diffOf, apply, deletePod, diff, rollout, scale } from "./mutate.ts";
import { ALL_NAMESPACES, panelChildren, type View } from "./panel.ts";
import { Publisher, type Registration } from "./publish.ts";
import { KINDS, type Kind } from "./tables.ts";
import {
  contexts,
  describe,
  get,
  list,
  logs,
  namespaces,
  readContexts,
  topCall,
  type Call,
} from "./tools.ts";

const TOOLS: Record<string, (call: Call, input: unknown) => Promise<Card>> = {
  "k8s.contexts": contexts,
  "k8s.namespaces": namespaces,
  "k8s.get": get,
  "k8s.describe": describe,
  "k8s.logs": logs,
  "k8s.top": topCall,
  "k8s.rollout": rollout,
  "k8s.scale": scale,
  "k8s.delete_pod": deletePod,
  "k8s.diff": diff,
  "k8s.apply": apply,
};
/** Longest a production question waits for its answer. */
const DIALOG_MS = 120_000;
/** The most of a diff an approval card shows; the host drops a longer preview whole. */
const SHOWN_DIFF = 3000;

export const USAGE =
  "Use /k8s, /k8s <pods|deployments|services|events|nodes|namespaces> or /k8s diff <manifest path>";

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  context: string | undefined;
  namespace: string | undefined;
  all: boolean;
  kind: Kind;
  notice: string;
  detail: View["detail"];
  diff: View["diff"];
}

export class Consumer {
  private readonly diffed = new Map<string, number>();
  private readonly host: Host;
  private readonly publisher: Publisher;
  private readonly sessions = new Map<string, Session>();
  /** The run each session last sent a model request in. */
  private readonly runs = new Map<string, string>();

  constructor(
    instance: PluginHostInstance,
    request: Request,
    registrations: { readonly panel: Registration; readonly status: Registration },
    private readonly workspace: string,
    private readonly now: () => number = Date.now,
  ) {
    this.host = new Host(instance, request);
    this.publisher = new Publisher(this.host, registrations);
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        context: undefined,
        namespace: undefined,
        all: false,
        kind: "pods",
        notice: "",
        detail: undefined,
        diff: undefined,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private call(
    config: Configuration,
    signal?: AbortSignal,
    confirm: Call["confirm"] = async () => false,
  ): Call {
    return {
      config,
      workspace: this.workspace,
      signal,
      now: this.now,
      confirm,
      diffed: this.diffed,
    };
  }

  private async status(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    let text = "";
    let danger = false;
    if (config.statusSegment) {
      try {
        const target = await resolve(config, {}, undefined);
        const known = await readContexts(config, undefined);
        const namespace =
          config.namespace ||
          known.contexts.find((entry) => entry.name === target.context)?.namespace ||
          "default";
        text = clip(
          config.statusFormat
            .replaceAll("{context}", target.context)
            .replaceAll("{namespace}", namespace),
          120,
        );
        danger = target.protected && config.statusTone;
      } catch {
        // No kubectl or no context: the segment hides rather than shows a stale one.
      }
    }
    await this.publisher.status(occurrenceId, scope, text, danger ? "danger" : "neutral");
  }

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

  /**
   * `model.before_request`: the agent may have switched the context since the status was drawn, so
   * each request after a run's first refreshes it (the first follows `message.committed`).
   */
  async hook(occurrenceId: string, input: PluginTransformInput) {
    try {
      const { scope } = input;
      const seen = this.runs.get(scope.sessionId);
      this.runs.set(scope.sessionId, scope.runId);
      if (seen === scope.runId)
        await this.status(occurrenceId, scope, await this.host.settings(occurrenceId, scope));
    } catch (error) {
      process.stderr.write(`kubernetes: ${String(error).slice(0, 300)}\n`);
    }
    return { status: "unchanged" } as const;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    signal: AbortSignal | undefined,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    if (tool === "k8s.apply.preview") {
      const { digest, ...asked } = input as Record<string, PluginHostJson>;
      // A fresh set: showing this on a card is not the k8s.diff an apply requires.
      const call = { ...this.call(config, signal), diffed: new Map<string, number>() };
      const { card } = await diffOf(call, asked);
      const same = card.meta.some((fact) => fact.key === "digest" && fact.value === digest);
      const target = card.meta
        .filter((fact) => fact.key !== "digest")
        .map((fact) => `${fact.key} ${fact.value}`)
        .join(", ");
      return [
        ...(same
          ? []
          : ["The manifest or target differs from the digest named; the apply will refuse."]),
        `${card.summary} (${target})`,
        ...(card.text.length > SHOWN_DIFF
          ? [
              `Only the start of the diff is shown: ${SHOWN_DIFF} of ${card.text.length} characters.`,
            ]
          : []),
        card.text.slice(0, SHOWN_DIFF),
      ].join("\n");
    }
    const run = TOOLS[tool];
    if (!run) throw new Error("Unknown handler");
    const confirm = async (title: string, message: string) => {
      try {
        const value = await this.host.effect(
          occurrenceId,
          confirmDialog(title, { message, confirmLabel: "Change", declineLabel: "Refuse" }),
          DIALOG_MS,
        );
        return expectDialogValue(value).confirmed === true;
      } catch {
        return false;
      }
    };
    return toHostJson(await run(this.call(config, signal, confirm), input));
  }

  /** The panel's view for the session's choices; a failure becomes a notice, not an exception. */
  private async build(config: Configuration, session: Session): Promise<View> {
    const call = this.call(config);
    const target = await resolve(
      config,
      {
        context: config.context === "" ? session.context : undefined,
        namespace: config.namespace === "" && !session.all ? session.namespace : undefined,
      },
      undefined,
    );
    const all = session.all && config.namespace === "";
    const [known, spaces, grid] = await Promise.all([
      readContexts(config, undefined).catch(() => undefined),
      config.namespace === ""
        ? list(call, "namespaces", target, {
            all: false,
            selector: undefined,
            name: undefined,
            limit: 31,
          }).catch(() => undefined)
        : undefined,
      list(call, session.kind, target, {
        all,
        selector: undefined,
        name: undefined,
        limit: MAX_ROWS,
      }).catch((error: unknown) => String(error instanceof Error ? error.message : error)),
    ]);
    return {
      notice: [session.notice, typeof grid === "string" ? grid : ""]
        .filter((part) => part !== "")
        .join("\n"),
      context: target.context,
      protected: target.protected,
      namespace:
        target.namespace ??
        known?.contexts.find((entry) => entry.name === target.context)?.namespace ??
        "",
      allNamespaces: all,
      pinnedContext: config.context !== "",
      pinnedNamespace: config.namespace !== "",
      contexts: known?.contexts.map((entry) => entry.name) ?? [],
      namespaces: spaces?.rows.map((row) => row[0] ?? "") ?? [],
      kind: session.kind,
      grid: typeof grid === "string" ? undefined : { columns: grid.columns, rows: grid.rows },
      detail: session.detail,
      diff: session.diff,
    };
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    let view: View;
    try {
      view = await this.build(config, session);
    } catch (error) {
      view = {
        notice: error instanceof Error ? error.message : String(error),
        context: "no context",
        protected: false,
        namespace: "",
        allNamespaces: false,
        pinnedContext: false,
        pinnedNamespace: false,
        contexts: [],
        namespaces: [],
        kind: session.kind,
        grid: undefined,
        detail: undefined,
        diff: undefined,
      };
    }
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config),
      view.notice || "Kubernetes",
    );
    await this.status(occurrenceId, scope, config);
    return { status: clip(view.notice || "shown", 256) };
  }

  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 1100)
    )
      throw new Error(USAGE);
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    if ((KINDS as readonly string[]).includes(said)) session.kind = said as Kind;
    else if (said.startsWith("diff ")) await this.diffIn(config, session, said.slice(5).trim());
    else if (said !== "") throw new Error(USAGE);
    return this.show(occurrenceId, scope, config);
  }

  private async diffIn(config: Configuration, session: Session, path: string) {
    try {
      const { card, changed } = await diffOf(this.call(config), {
        path,
        ...(session.context === undefined || config.context !== ""
          ? {}
          : { context: session.context }),
        ...(session.namespace === undefined || config.namespace !== "" || session.all
          ? {}
          : { namespace: session.namespace }),
      });
      session.diff = { path, text: changed ? card.text : "" };
      session.notice = card.summary;
    } catch (error) {
      session.diff = undefined;
      session.notice = error instanceof Error ? error.message : String(error);
    }
  }

  private async describeIn(config: Configuration, session: Session, said: string) {
    const match = /^([a-z][a-z0-9.]{0,62})[/\s]+(\S{1,253})$/u.exec(said.trim());
    if (!match) {
      session.notice = "Type kind/name, for example pods/web-1.";
      return;
    }
    try {
      const target = await resolve(
        config,
        {
          context: config.context === "" ? session.context : undefined,
          namespace: config.namespace === "" && !session.all ? session.namespace : undefined,
        },
        undefined,
      );
      const card = await describe(this.call(config), {
        kind: match[1],
        name: match[2],
        context: target.context,
        ...(target.namespace === undefined ? {} : { namespace: target.namespace }),
      });
      session.detail = { title: card.summary, text: card.text };
    } catch (error) {
      session.detail = undefined;
      session.notice = error instanceof Error ? error.message : String(error);
    }
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    if (value.kind === "choice" && nodeId === "context") {
      session.context = value.optionId;
      session.namespace = undefined;
      session.all = false;
      session.detail = undefined;
      session.diff = undefined;
    } else if (value.kind === "choice" && nodeId === "namespace") {
      session.all = value.optionId === ALL_NAMESPACES;
      session.namespace = session.all ? undefined : value.optionId;
    } else if (value.kind === "choice" && nodeId === "kind") {
      if ((KINDS as readonly string[]).includes(value.optionId))
        session.kind = value.optionId as Kind;
    } else if (value.kind === "input" && nodeId === "describe")
      await this.describeIn(config, session, value.text);
    else if (value.kind === "input" && nodeId === "diff-path") {
      if (value.text.trim() === "") session.diff = undefined;
      else await this.diffIn(config, session, value.text.trim());
    } else if (value.kind !== "press")
      session.notice = "Not changed: that action is not supported.";
    else if (nodeId !== "refresh") session.notice = "That action is no longer available.";
    return this.show(occurrenceId, scope, config);
  }
}
