import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "docs-gen";
export const IDLE =
  "Use /docs-gen readme, /docs-gen api <path>, /docs-gen changelog-entry or /docs-gen explain <path> to draft documentation.";
export const ACTION = {
  id: "docs-gen-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMAND = "docs-gen";
export const MISSING = "docs_gen_missing";
export const APPLY = "docs_gen_apply";
export const root = {
  kind: "group" as const,
  nodeId: "docs-gen",
  label: "Documentation generator",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "run", label: "Draft again" },
  ],
};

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
    contributionId: "docs-gen-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
/** Where the view registration sits in `declarations`. */
export const VIEW_AT = manifest.tools.length + manifest.commands.length;
