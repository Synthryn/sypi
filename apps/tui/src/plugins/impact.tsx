/** @jsxImportSource @sytui/react */

import {
  Button,
  Panel,
  RichText,
  ScrollArea,
  Stack,
  Text,
  type UIActionContext,
} from "@sytui/react";
import { createActionBinding } from "sytui/ui";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import type { PluginRequestImpact } from "../../../../packages/runtime/src/plugins/request-impact.ts";
import type {
  PluginRegistryInspection,
  InstallationInspectionPreview,
} from "../../../../packages/runtime/src/plugins/install-plan.ts";

/** Trusted caller revisions must change when selected metadata or connection changes. */
export interface InstallationInspectionSelection {
  readonly selectionRevision: string;
  readonly generation: number;
  readonly connectionId: string;
  readonly connected: boolean;
}

let nextNodeId = 51_000_000n;
const nodeId = () => (nextNodeId++).toString(10);
const scrollBinding = createActionBinding({
  commandId: "installation-impact.scroll",
  title: "scroll declared installation impact",
  keyboardRoutes: ["ArrowUp", "ArrowDown", "PageUp", "PageDown"].map((key) => ({
    keys: [key],
  })),
  pointerRoutes: [{ gesture: "scroll", button: null }],
});

export function disclosure(preview: InstallationInspectionPreview | null): string[] {
  if (!preview) return [];
  if (preview.status === "rejected") return ["Inspection rejected. No installation authorized."];
  const { declared } = preview;
  const { impact } = declared;
  const lines = [
    "Declared metadata only; not an installation plan or approval.",
    `Metadata digest: ${preview.metadataIdentity.digest}`,
    "This digest is NOT an artifact hash or proof of trust.",
    `Declared packages: ${impact.plugins.length}; user commands: ${impact.plugins.reduce((total, plugin) => total + plugin.commandIds.length, 0)} (shared dependencies counted once).`,
    `Context bytes: measured ${impact.contextBytes.measuredSubtotal}; estimated ${impact.contextBytes.estimatedSubtotal}; unknown owners ${impact.contextBytes.unknownPlugins.map((item) => item.id).join(", ") || "none"}.`,
    `Tokens: measured ${impact.tokens.measuredSubtotal}; estimated ${impact.tokens.estimatedSubtotal}; unknown owners ${impact.tokens.unknownPlugins.map((item) => item.id).join(", ") || "none"}.`,
    "Declared estimates are not measured whole-request marginal model cost. External overhead is unknown, not zero; invocation and history can create later cost even with zero always-on contribution.",
    declared.qualification.status === "unqualified"
      ? `Host qualification missing: ${declared.qualification.missing.join(", ")}`
      : "Compatibility matched supplied inputs only; no host enforcement or trust proven.",
    `Missing: ${preview.missing.join(", ")}`,
    "This declaration-only inspection does not observe the live registry or whole-request model accounting.",
  ];
  const commandNames = new Map<string, string[]>();
  const toolNames = new Map<string, string[]>();
  for (const manifest of declared.manifests) {
    const owner = `${manifest.identity.origin}/${manifest.identity.id}@${manifest.identity.version}`;
    for (const [contributions, names] of [
      [manifest.commands, commandNames],
      [manifest.tools, toolNames],
    ] as const) {
      for (const contribution of contributions) {
        const name = "name" in contribution ? contribution.name : contribution.contributionId;
        const owners = names.get(name);
        if (owners) owners.push(owner);
        else names.set(name, [owner]);
      }
    }
    const projected = impact.plugins.find(
      (plugin) =>
        plugin.identity.id === manifest.identity.id &&
        plugin.identity.namespace === manifest.identity.origin &&
        plugin.identity.version === manifest.identity.version &&
        plugin.identity.digest === manifest.identity.digest,
    );
    const review = preview.review.find(
      (item) =>
        item.identity.origin === manifest.identity.origin &&
        item.identity.id === manifest.identity.id &&
        item.identity.version === manifest.identity.version &&
        item.identity.digest === manifest.identity.digest,
    );
    lines.push(
      `Owner: ${owner}; declared identity digest: ${manifest.identity.digest}`,
      `Dependencies: ${manifest.dependencies.map((dependency) => `${dependency.origin}/${dependency.id}@${dependency.version} (${dependency.digest})`).join(", ") || "none"}`,
      `User commands (${manifest.commands.length}): ${manifest.commands.map((command) => `${command.id} /${command.name}: ${command.description}`).join("; ") || "none"}`,
      `Qualified command IDs: ${projected?.commandIds.join(", ") || "none"}`,
      `Model tools (${manifest.tools.length}): ${manifest.tools.map((tool) => `${tool.contributionId}: ${tool.description}; input ${JSON.stringify(tool.inputSchema)}; output ${JSON.stringify(tool.outputSchema)}; consent plugin/tool.invoke`).join("; ") || "none"}`,
      `Hooks: ${manifest.hooks.map((hook) => `${hook.event} when ${hook.activation}`).join("; ") || "none"}`,
      `Loops: ${manifest.loops?.map((loop) => `${loop.contributionId}: ${loop.label}`).join("; ") || "none"}`,
      `Provider adapters: ${manifest.providers?.map((provider) => `${provider.contributionId}: ${provider.family} (${provider.adapterContract})`).join("; ") || "none"}`,
      `Layouts: ${manifest.ui.layouts?.map((layout) => `${layout.contributionId}: ${layout.placement.slot}`).join("; ") || "none"}`,
      `Execution: ${manifest.entry.kind === "process" ? JSON.stringify([manifest.entry.command, ...manifest.entry.args]) : "declarative only"}`,
      `Runtimes: ${manifest.runtimes.map((runtime) => `${runtime.kind} ${runtime.range}, managed ${runtime.managed}`).join("; ") || "none"}`,
      `Requested permissions (not grants): ${review?.permissions.mode === "inherit-profile" ? "inherits profile permissions" : manifest.requestedCapabilities.join(", ") || "none"}`,
      `Trust: ${review?.signature ?? "unsigned"}; execution: ${review?.executionTrust ?? "unknown"}`,
      `Host protocol: ${manifest.hostProtocol}; platforms: ${manifest.platforms.join(", ")}`,
      `UI: ${manifest.ui.surfaces.join(", ") || "none"}; portable ${manifest.ui.portable}`,
      `Rich renderers requested: ${manifest.ui.richRenderers?.join(", ") || "none"}; portable fallback retained`,
      `Static prompt contributions: ${manifest.impact.staticPrompt.join("; ") || "none"}`,
      `Conditional prompt: ${manifest.impact.conditionalPrompt.map((item) => `${item.trigger}: ${item.measurement}`).join("; ") || "none"}`,
      `Model-call triggers: before invocation ${manifest.impact.modelCalls.beforeInvocation}; after invocation ${manifest.impact.modelCalls.afterInvocation}`,
      `Declared context bytes: ${JSON.stringify(projected?.contextBytes)}; tokens: ${JSON.stringify(projected?.tokens)}`,
    );
  }
  for (const [kind, names] of [
    ["command", commandNames],
    ["tool", toolNames],
  ] as const) {
    for (const [name, owners] of names) {
      if (owners.length > 1)
        lines.push(
          `Declared ${kind} ${kind === "tool" ? "ID" : "name"} collision: ${name}; owners: ${owners.join(", ")}`,
        );
    }
  }
  return lines;
}

export function requestDisclosure(impact: PluginRequestImpact): string[] {
  if (impact.status === "unobservable")
    return [`Model request impact: unobservable (${impact.reason}); not zero.`];
  return [
    `Selected model: ${impact.family}/${impact.model}. Complete first-turn normal-core JSON body comparison; no request is sent.`,
    `Identical comparison input on both sides: ${JSON.stringify(impact.comparisonInput)}. This is not the next message/history or an invoice.`,
    `Serialized bytes (measured): current ${impact.before.bytes}; proposed ${impact.after.bytes}; change ${impact.delta.bytes}.`,
    `Input tokens (estimated): current ${impact.before.estimatedTokens}; proposed ${impact.after.estimatedTokens}; change ${impact.delta.estimatedTokens}. ${impact.tokenSource}.`,
    ...impact.variable.map((note) => `Variable: ${note}`),
    ...impact.unobservable.map((note) => `Unobservable: ${note}`),
  ];
}

export function registryDisclosure(registry: PluginRegistryInspection): string[] {
  if (registry.status === "unavailable")
    return ["Active plugin command registry: unavailable, not zero collisions."];
  return [
    "Active plugin command names checked; core aliases and model-tool wire aliases are not covered.",
    ...(registry.collisions.length
      ? registry.collisions.map(
          (collision) =>
            `Active command name collision if enabled in profile ${collision.profileId}: /${collision.name}; owners: ${collision.owners.map((owner) => `${owner.origin}/${owner.packageId}:${owner.contributionId}`).join(", ")}`,
        )
      : ["No proposed command names collide with other currently active plugin commands."]),
  ];
}

/** Inspection-only surface; the injected reader never receives installation authority. */
export function createInstallationImpactView(
  initial: InstallationInspectionSelection,
  callbacks: {
    readonly inspect: (
      selection: InstallationInspectionSelection,
    ) => Promise<InstallationInspectionPreview>;
    readonly close: () => void;
  },
) {
  let selection = Object.freeze({ ...initial });
  let preview: InstallationInspectionPreview | null = null;
  let status = "Not inspected. Refresh explicitly to read selected declarations.";
  let pending = false;
  let disposed = false;
  let closed = false;
  let epoch = 0;
  let refreshId = nodeId();
  const closeId = nodeId();
  const detailsId = nodeId();
  let scrollRow = 0;
  let delta = 0;
  let navigation: string | null = null;
  const source = createReactView({
    initialState: 0,
    render: (_revision, context) => {
      const columns = context.viewport.columns;
      const rows = context.viewport.rows;
      const measurement = context.measuredScrollFor?.(detailsId);
      const placement = measurement?.commit.geometry?.placements.find(
        (item) =>
          item.node === detailsId &&
          item.node === measurement.target.node &&
          item.generation === measurement.target.generation &&
          item.nativeNode === measurement.target.nativeNode,
      );
      if (placement && (delta !== 0 || navigation !== null)) {
        const maximum = Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
        const stride = Math.max(1, placement.contentRect.height - 2);
        scrollRow = Math.max(
          0,
          Math.min(
            maximum,
            placement.scrollOffset.rows +
              (navigation === "pageup" ? -stride : navigation === "pagedown" ? stride : delta),
          ),
        );
        // An eager render sees the previous frame; only a measured render consumes the queued scroll.
        delta = 0;
        navigation = null;
      }
      return (
        <>
          {closed ? null : (
            <>
              <OwnedAction
                commandId="installation-impact.refresh"
                key={refreshId}
                onAction={refresh}
              />
              <OwnedAction commandId="installation-impact.close" onAction={closeInspection} />
              <OwnedAction commandId="installation-impact.scroll" onAction={scroll} />
            </>
          )}
          <Panel
            label="declared installation impact"
            className="col gap-1 p-1 grow min-h-0"
            style={{
              layout: {
                width: { kind: "cells", value: columns },
                height: { kind: "cells", value: rows },
              },
            }}
          >
            <Text text="Declared installation impact" className="fg-accent bold" />
            <Text text="Inspection only. No install, approval, trust or activation." />
            <ScrollArea
              followEnd={false}
              id={detailsId}
              label="installation impact details"
              className="col gap-1 grow min-h-0 min-w-0 w-full"
              offsetRow={scrollRow}
              scrollCommandId="installation-impact.scroll"
              bindings={[scrollBinding]}
            >
              {[status, ...disclosure(preview)].map((text) => (
                <RichText
                  columns={Math.max(1, columns - 4)}
                  wrap
                  blocks={[{ kind: "paragraph", text }]}
                />
              ))}
            </ScrollArea>
            <Stack direction="column" gap={0}>
              <Button
                id={refreshId}
                label="Refresh declared impact"
                commandId="installation-impact.refresh"
                disabled={pending || !selection.connected || closed}
              >
                Refresh
              </Button>
              <Button
                id={closeId}
                label="Close impact inspection"
                commandId="installation-impact.close"
                disabled={closed}
              >
                Close
              </Button>
            </Stack>
          </Panel>
        </>
      );
    },
  });
  function publish(): void {
    if (!disposed) source.updateState((revision) => revision + 1);
  }
  function trusted(context: UIActionContext, command: string): boolean {
    return (
      !disposed &&
      !closed &&
      context.commandId === command &&
      (context.inputRoute === "keyboard" || context.inputRoute === "pointer")
    );
  }
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    epoch += 1;
    preview = null;
    source.dispose();
  }
  async function refresh(context: UIActionContext): Promise<void> {
    if (!trusted(context, "installation-impact.refresh") || pending || !selection.connected) return;
    const captured = selection;
    const attempt = ++epoch;
    pending = true;
    preview = null;
    scrollRow = 0;
    status = "Reading selected declarations…";
    publish();
    try {
      const result = await callbacks.inspect(captured);
      if (disposed || closed || attempt !== epoch || captured !== selection) return;
      preview = result;
      status =
        result.status === "inspection-only"
          ? "Declared metadata inspected; installation remains unauthorized."
          : "Selected metadata unavailable or rejected.";
    } catch {
      if (disposed || closed || attempt !== epoch || captured !== selection) return;
      status = "Inspection unavailable. No installation authorized.";
    } finally {
      if (!disposed && !closed && attempt === epoch && captured === selection) {
        pending = false;
        refreshId = nodeId();
        publish();
      }
    }
  }
  function closeInspection(context: UIActionContext): void {
    if (!trusted(context, "installation-impact.close")) return;
    closed = true;
    epoch += 1;
    pending = false;
    preview = null;
    status = "Inspection closed.";
    publish();
    callbacks.close();
  }
  function scroll(context: UIActionContext): void {
    if (!trusted(context, "installation-impact.scroll")) return;
    const key = context.key?.toLowerCase().replaceAll("-", "");
    navigation =
      context.inputRoute === "keyboard" && (key === "pageup" || key === "pagedown") ? key : null;
    delta =
      context.inputRoute === "keyboard"
        ? context.key === "up"
          ? -1
          : context.key === "down"
            ? 1
            : 0
        : (context.pointer?.wheel?.deltaRow ?? context.pointer?.dy ?? 0);
    publish();
  }
  return {
    source,
    update(next: InstallationInspectionSelection): void {
      if (disposed || closed) return;
      if (
        next.selectionRevision === selection.selectionRevision &&
        next.generation === selection.generation &&
        next.connectionId === selection.connectionId &&
        next.connected === selection.connected
      )
        return;
      selection = Object.freeze({ ...next });
      epoch += 1;
      preview = null;
      pending = false;
      refreshId = nodeId();
      scrollRow = 0;
      status = next.connected
        ? "Selection changed. Refresh to inspect current metadata."
        : "Disconnected. Inspection unavailable.";
      publish();
    },
    dispose,
  };
}
