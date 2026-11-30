import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "discord";
export const IDLE_TEXT = "Use /discord to see the channels your bot can read.";
export const ACTION = { id: "discord-action", inputContract: "json-v1", outputContract: "json-v1" };
// A view's required interactions must be exactly the node kinds it draws, so the registered
// placeholder draws all of them and each publication declares only what it uses.
export const root = {
  kind: "group" as const,
  nodeId: "discord",
  label: "Messages",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE_TEXT },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
    { kind: "input" as const, nodeId: "compose", label: "Message", value: "", maxBytes: 2400 },
  ],
};

/** The panel is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  ...manifest.commands.map(
    (command, position): ContributionDescriptor => ({
      kind: "command",
      contributionId: command.id,
      name: command.name,
      description: command.description,
      handler: { id: command.id, inputContract: "json-v1", outputContract: "json-v1" },
      placement: { surface: "command-palette", position },
    }),
  ),
  {
    kind: "view",
    contributionId: "discord-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button", "input"],
    fallback: { kind: "text", text: IDLE_TEXT },
    root,
    actionHandler: ACTION,
  },
];
