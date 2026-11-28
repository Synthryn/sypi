import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery, ContributionDescriptor } from "sypi/sdk/contributions";
import { installThemes, planInstall, type InstallPlan } from "./install.ts";
import { ICON_PACKS } from "./icon-packs.ts";
import { THEMES } from "./themes.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export const commandHandler = { id: "themes", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "themes-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const handlers = [commandHandler, actionHandler];

const IDLE = "Use /themes [folder] to install the theme pack.";
const root = {
  kind: "group" as const,
  nodeId: "themes",
  label: "Theme pack",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "themes",
    name: "themes",
    description: "Install the SyPi theme pack into your user themes folder",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "themes-view",
    viewId: "themes",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];

interface Context {
  viewRevision: string;
  status: string;
  preview: string;
  pending?: { folder: string; plan: InstallPlan; elsewhere: boolean } | undefined;
}

/** One line per file: what the install will do with it. */
export function describePlan(plan: InstallPlan): string {
  const state = (id: string) =>
    plan.kept.includes(id)
      ? "kept (your own file)"
      : plan.present.includes(id)
        ? "already installed"
        : "will be added";
  const themes = (["dark", "light"] as const).map((scheme) => {
    const group = THEMES.filter((theme) => theme.scheme === scheme);
    const lines = group.map(
      (theme) => `${theme.name} (${theme.id}, ${theme.scheme}): ${state(theme.id)}`,
    );
    return [`${scheme === "dark" ? "Dark" : "Light"} themes (${group.length})`, ...lines].join(
      "\n",
    );
  });
  const packs = [
    `Icon packs (${ICON_PACKS.length})`,
    ...ICON_PACKS.map((pack) => `${pack.name} (${pack.id}): ${state(`icons/${pack.id}`)}`),
  ].join("\n");
  return [...themes, packs].join("\n\n");
}

export class ThemesConsumer {
  private readonly contexts = new Map<string, Context>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    /** The default themes folder; `standard` is false when SyPi's own folder cannot be derived. */
    private readonly fallback: { readonly folder: string; readonly standard: boolean } | undefined,
  ) {}
  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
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
  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const children = [
      { kind: "text" as const, nodeId: "status", text: context.status },
      ...(context.preview === ""
        ? []
        : [{ kind: "text" as const, nodeId: "preview", text: context.preview }]),
      ...(context.pending
        ? [
            { kind: "button" as const, nodeId: "install", label: "Install themes" },
            { kind: "button" as const, nodeId: "cancel", label: "Discard" },
          ]
        : []),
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
          viewId: "themes",
          viewRevision: randomUUID(),
        },
        requiredInteractions: context.pending ? ["group", "text", "button"] : ["group", "text"],
        fallback: { kind: "text", text: `${context.status}\n${context.preview}`.trim() },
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
  /** Shows what would be installed where; nothing is written until Install themes. */
  async command(occurrenceId: string, scope: PluginHostScope, text: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (text !== undefined && text !== null && (typeof text !== "string" || text.length > 1024))
      throw new Error("Use /themes [folder]");
    const key = this.key(scope);
    const context: Context = {
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      status: "",
      preview: "",
    };
    this.contexts.set(key, context);
    try {
      const folder =
        typeof text === "string" && text.trim() !== "" ? text.trim() : this.fallback?.folder;
      const elsewhere =
        !(typeof text === "string" && text.trim() !== "") && this.fallback?.standard === false;
      if (folder === undefined || !isAbsolute(folder))
        throw new Error(
          "Cannot tell where your themes folder is; pass it: /themes /absolute/path/to/themes",
        );
      const plan = planInstall(folder);
      context.pending = plan.install.length > 0 ? { folder, plan, elsewhere } : undefined;
      context.preview = describePlan(plan);
      context.status =
        plan.install.length > 0
          ? `Ready to add ${plan.install.length} file(s) (themes and icon packs) to ${folder}. Nothing is written until you choose Install themes; SyPi then lists them in Settings > Appearance at once.${elsewhere ? ` SyPi's themes folder was not provided, so set Settings > Appearance > User themes folder to ${folder}.` : ""}`
          : `Nothing to install in ${folder}: every pack file is already there or kept.`;
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, pending: context.pending !== undefined };
  }
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Open /themes first");
    const pending = context.pending;
    if (params.value.kind === "press" && pending && params.nodeId === "install") {
      try {
        // Plan again: a file added since the preview is kept, not replaced.
        const written = installThemes(pending.folder, planInstall(pending.folder));
        context.status = `Installed ${written} file(s) in ${pending.folder}; choose a theme or an icon pack (Appearance > Icons) in Settings, no restart needed.${pending.elsewhere ? ` Set Settings > Appearance > User themes folder to ${pending.folder} first.` : ""}`;
        context.preview = "";
        context.pending = undefined;
      } catch (error) {
        context.status = `Not installed: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else if (params.value.kind === "press" && pending && params.nodeId === "cancel") {
      context.status = "Discarded; nothing was written.";
      context.preview = "";
      context.pending = undefined;
    } else throw new Error("Unsupported themes action");
    await this.publish(params.occurrenceId, params.scope, context);
    return { status: context.status, pending: context.pending !== undefined };
  }
}
