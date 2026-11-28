import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, VIEWS, type Configuration, type View } from "./config.ts";
import { IDLE, NOTICE, VIEW_ID } from "./declarations.ts";
import { Doctor } from "./doctor.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import type { System } from "./system.ts";
import { check, checkInput } from "./tools.ts";

export type { Request } from "./host.ts";
const OFF = "env-doctor is turned off in its settings.";
const UNCHANGED = { status: "unchanged" } as const;

export interface Registrations {
  readonly panel: Registration;
  readonly notice: Registration;
}

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly views = new Map<string, View>();
  private readonly started = new Set<string>();
  private readonly doctor: Doctor;
  private readonly host: Host;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registrations: Registrations,
    workspace: string,
    makeSystem?: (config: Configuration) => System,
    clock?: () => number,
  ) {
    this.host = new Host(instance, request);
    this.doctor = new Doctor(workspace, makeSystem, clock);
  }

  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.host.request("host.configuration.read", {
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

  private async panel(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
    force: boolean,
  ) {
    const children = panelChildren({
      config,
      report: await this.doctor.report(config, force),
      view: this.views.get(scope.sessionId) ?? config.view,
      notice,
    });
    await this.host.publish(occurrenceId, scope, this.registrations.panel, VIEW_ID, {
      requiredInteractions: interactionsOf(children),
      fallback: notice === "" ? IDLE : notice,
      root: { kind: "group", nodeId: "env-doctor", label: "Toolchain", children },
    });
  }

  /** `/doctor` checks and shows the panel. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.trim() !== "")
    )
      throw new Error("Use /doctor");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    await this.panel(occurrenceId, scope, config, "", true);
    return { status: "shown" };
  }

  /** A choice or a press in the panel; the copy and ask buttons never reach the package. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    let notice = "";
    let force = false;
    if (!config.enabled) notice = OFF;
    else if (value.kind === "choice" && nodeId === "view") {
      if ((VIEWS as readonly string[]).includes(value.optionId))
        this.views.set(scope.sessionId, value.optionId as View);
    } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else
      notice =
        nodeId.startsWith("client:") || nodeId.startsWith("payload:")
          ? "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message."
          : "That action is no longer available.";
    await this.panel(occurrenceId, scope, config, notice, force);
    return { status: notice.slice(0, 256) };
  }

  /** `message.before_request`: the first message of a session checks once and says so when something is off. */
  async hook(occurrenceId: string, input: PluginTransformInput) {
    try {
      if (input.phase !== "message.before_request") return UNCHANGED;
      const { scope } = input;
      const config = await this.settings(occurrenceId, scope);
      if (!config.enabled || !config.checkOnStart || this.started.has(scope.sessionId))
        return UNCHANGED;
      if (this.started.size > 256) this.started.clear();
      this.started.add(scope.sessionId);
      const { problems } = await this.doctor.report(config);
      if (problems > 0)
        await this.host.notify(
          occurrenceId,
          scope,
          this.registrations.notice,
          NOTICE,
          "warning",
          config.startNotice.replaceAll("{count}", String(problems)),
        );
    } catch (error) {
      process.stderr.write(`env-doctor: start check: ${String(error).slice(0, 300)}\n`);
    }
    return UNCHANGED;
  }

  /** `doctor.check`: a read-only table of versions and commands. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "doctor.check") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    return check(
      await this.doctor.report(config),
      checkInput(input, config),
    ) as unknown as PluginHostJson;
  }
}
