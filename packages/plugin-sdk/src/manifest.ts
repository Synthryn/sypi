import type { ContributionDescriptor } from "../../protocol/src/plugin-contribution-contract.ts";
import type { PluginManifest } from "../../protocol/src/schemas/plugin-manifest.ts";

/**
 * The `sypi-plugin.json` of a plugin, worked out from its declarations so that the two cannot drift:
 * commands, tools, loops, providers, layouts, hooks, surfaces, rich renderers and
 * `presentation.publish` come from them. Every other field has the default of a Node plugin built to `dist/main.js` that adds nothing
 * to prompts; a field you pass replaces what was worked out or defaulted.
 */
export function pluginManifest(
  declarations: readonly ContributionDescriptor[],
  {
    id,
    version,
    origin = `local:${id}`,
    ...fields
  }: Partial<PluginManifest> & {
    readonly id: string;
    readonly version: string;
    readonly origin?: string;
  },
): PluginManifest {
  const of = <Kind extends ContributionDescriptor["kind"]>(kind: Kind) =>
    declarations.filter(
      (item): item is Extract<ContributionDescriptor, { kind: Kind }> => item.kind === kind,
    );
  const views = of("view");
  const loops = of("loop");
  const providers = of("provider");
  const layouts = of("layout");
  const notifications = of("notification");
  // One entry per event, with every flag any declaration for that event asks for.
  const hooks = new Map<string, PluginManifest["hooks"][number]>();
  for (const item of declarations) {
    if (
      item.kind !== "observer" &&
      item.kind !== "session-event" &&
      item.kind !== "transforming-hook" &&
      item.kind !== "controller"
    )
      continue;
    hooks.set(item.phase, {
      ...hooks.get(item.phase),
      event: item.phase,
      activation: "enabled",
      ...("includeText" in item ? { includeText: true } : {}),
      ...("includeResults" in item ? { includeResults: true } : {}),
    });
  }
  const richRenderers = new Set(views.flatMap((view) => (view.rich ? [view.rich.kind] : [])));
  return {
    manifestVersion: 1,
    identity: { origin, id, version },
    hostProtocol: "1.x",
    platforms: ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"],
    dependencies: [],
    entry: { kind: "process", command: "node", args: ["dist/main.js"] },
    runtimes: [{ kind: "node", range: "^22.22.3 || ^24.15.0 || ^26.0.0", managed: false }],
    commands: of("command").map(({ contributionId, name, description, icon, aliases }) => ({
      id: contributionId,
      name,
      description,
      ...(icon === undefined ? {} : { icon }),
      ...(aliases === undefined ? {} : { aliases }),
    })),
    tools: of("tool"),
    ...(loops.length === 0 ? {} : { loops }),
    ...(providers.length === 0 ? {} : { providers }),
    hooks: [...hooks.values()],
    ui: {
      portable: true,
      surfaces: [
        ...new Set<string>([
          ...views.map((view) => view.placement.surface),
          // A notification is shown beside the session, and a component in its slot.
          ...(notifications.length === 0 ? [] : ["session-panel"]),
          ...of("component").map((component) => component.placement.slot),
        ]),
      ],
      ...(richRenderers.size === 0 ? {} : { richRenderers: [...richRenderers] }),
      ...(layouts.length === 0 ? {} : { layouts }),
    },
    state: { schema: 0, concurrentGenerationWrites: false },
    requestedCapabilities:
      views.length + notifications.length === 0 ? [] : ["presentation.publish"],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [],
      modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
      contextBytes: { status: "estimated", value: 0 },
      tokens: { status: "estimated", value: 0 },
    },
    ...fields,
  };
}
