import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { VIEW } from "./publish.ts";

// Named so the host's tool rule `computer.read` / `computer.control` in tools.approval matches them.
export const READ_TOOL = "read";
export const CONTROL_TOOL = "control";
export const VIEW_CONTRIBUTION = "computer-view";

export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  {
    kind: "view",
    contributionId: VIEW_CONTRIBUTION,
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: "Idle." },
    actionHandler: null,
    root: {
      kind: "group",
      nodeId: "computer",
      label: "Computer use",
      children: [{ kind: "text", nodeId: "status", text: "Idle." }],
    },
  },
];
