import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

const commandHandler = { id: "delegate", inputContract: "json-v1", outputContract: "json-v1" };
const tools = manifest.tools as ContributionDescriptor[];
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "delegate",
    name: "delegate",
    description: manifest.commands[0]?.description ?? "Delegate to a pre-approved role",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "subagents-status",
    viewId: "subagents",
    actionHandler: null,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["text"],
    fallback: {
      kind: "text",
      text: "Child status is also available in the host queue. No automatic resume.",
    },
    root: {
      kind: "text",
      nodeId: "status",
      text: "Use /delegate <role> <task>. Pre-approved roles only; one level; parent joins; Stop cascades; no automatic resume. Default provider/active/queued/total limits: 2/2/8/16; host configuration may narrow or raise them.",
    },
  },
  ...tools,
];
