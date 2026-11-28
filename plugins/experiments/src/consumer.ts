import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { root, VIEW } from "./declarations.ts";
import type { Engine } from "./engine.ts";
import { Refusal } from "./git.ts";
import { IDLE, interactionsOf, panelChildren } from "./panel.ts";
import { promptNote, refused } from "./report.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };
/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 3000;

/** The tools, the /experiments command and its panel, and the request hook. */
export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly configs = new Map<string, Configuration>();

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    readonly engine: Engine,
  ) {}

  /** The package settings admitted for the occurrence, read once per configuration revision. */
  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.configs.size > 16) this.configs.clear();
    this.configs.set(scope.configRevision, config);
    return config;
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
    config: Configuration,
    notice: string,
  ) {
    const children = panelChildren(this.engine.store.get(), config, notice);
    const key = JSON.stringify([scope.operationId, scope.runId]);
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
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: (notice === "" ? IDLE : notice).slice(0, 1024) },
        root: { ...root, children } as never,
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Refusal("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    try {
      if (!config.enabled)
        throw new Refusal("The experiments plugin is turned off in its settings.");
      switch (tool) {
        case "experiments.init":
          return await this.engine.init(input, config);
        case "experiments.run":
          return await this.engine.run(input, config, Math.max(0, remainingMs - MARGIN_MS), signal);
        case "experiments.log":
          return await this.engine.log(input, config);
        case "experiments.results":
          return this.engine.results(input);
        case "experiments.notes":
          return this.engine.notes(input);
        default:
          throw new Error(`Unknown tool ${tool}`);
      }
    } catch (error) {
      // A failed invocation reaches the model only as "denied by policy": the reason travels in a result.
      if (!(error instanceof Refusal)) throw error;
      if (tool !== "experiments.results") return refused(error.message);
      return {
        type: "experiments",
        summary: error.message.slice(0, 512),
        count: 0,
        columns: [],
        rows: [],
        truncated: false,
      };
    }
  }

  /** `model.before_request`: the state of an active session, so a long loop never loses its place. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request") return UNCHANGED;
    try {
      const config = await this.settings(occurrenceId, input.scope);
      const note = config.enabled ? promptNote(this.engine.store.get(), config) : "";
      return note === "" || input.instructions.length >= 128
        ? UNCHANGED
        : { status: "replaced", value: { instructions: [...input.instructions, note] } };
    } catch {
      // A broken setting is reported by /experiments; the request must not suffer.
      return UNCHANGED;
    }
  }

  /** `/experiments [stop|resume]`: shows the panel, or stops or resumes the session. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const word = typeof argument === "string" ? argument.trim().toLowerCase() : "";
    if (word !== "" && word !== "stop" && word !== "resume")
      throw new Error("Use /experiments, /experiments stop or /experiments resume");
    const config = await this.settings(occurrenceId, scope);
    const notice = this.toggle(word);
    await this.publish(occurrenceId, scope, config, notice);
    return { status: "shown" };
  }

  private toggle(word: string): string {
    if (word === "") return "";
    const changed = this.engine.setActive(word === "resume");
    if (!this.engine.store.get()) return "There is no session.";
    if (!changed)
      return word === "stop"
        ? "The session was already stopped."
        : "The session is already running.";
    return word === "stop"
      ? "Session stopped: the agent is no longer told about it and cannot run more experiments."
      : "Session resumed.";
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    let notice = "That action is no longer available.";
    if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") notice = "";
    else if (nodeId === "stop" || nodeId === "resume") notice = this.toggle(nodeId);
    await this.publish(occurrenceId, scope, config, notice);
    return { status: notice.slice(0, 256) };
  }
}
