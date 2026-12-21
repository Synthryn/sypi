import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

// The host validates these declarations against the reviewed manifest before registration.
const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
const handler = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
/** The request hook that adds the opt-in names-only line of installed skills. */
export const LIST_HOOK = "skills-list";
const actionHandler = handler("skills-action");
export const IDLE =
  "Search with /skills search <words>, install with /skills install <git URL or folder>, and list what is installed with /skills installed.";
export const root = {
  kind: "group" as const,
  nodeId: "skills",
  label: "Skills",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "skills",
    name: "skills",
    description:
      "Find, install and manage skills: /skills [search <words> | market [words] | install <source> | installed | update [name] | remove <name>]",
    handler: handler("skills"),
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "transforming-hook",
    contributionId: LIST_HOOK,
    phase: "model.before_request",
    handler: { id: LIST_HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "view",
    contributionId: "skills-view",
    viewId: "skills",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
