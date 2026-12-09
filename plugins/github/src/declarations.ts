import type { ContributionDescriptor } from "sypi/sdk/contributions";
import { STATUS_VIEW } from "./status.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

const handler = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
export const actionHandler = handler("github-action");
export const IDLE = "Use /pr for this branch's pull request, or /runs to see GitHub Actions runs.";
export const root = {
  kind: "group" as const,
  nodeId: "github",
  label: "GitHub",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};
const COMMANDS = {
  pr: "Show this branch's GitHub pull request card: /pr [owner/name] [number]",
  runs: "Show recent GitHub Actions runs: /runs [owner/name] [run id]",
  green:
    "Check this branch's pull request CI and, when it fails, hand the agent the fix loop: /green [owner/name] [number]",
};

export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as ContributionDescriptor[]),
  ...Object.entries(COMMANDS).map(
    ([name, description], position): ContributionDescriptor => ({
      kind: "command",
      contributionId: name,
      name,
      description,
      handler: handler(name),
      placement: { surface: "command-palette", position },
    }),
  ),
  // The status view is second to last and the panel last: the consumer finds their registrations by position.
  {
    kind: "view",
    contributionId: "github-status-view",
    viewId: STATUS_VIEW,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Pull request" },
    root: { kind: "text", nodeId: "state", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: "github-view",
    viewId: "github",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
