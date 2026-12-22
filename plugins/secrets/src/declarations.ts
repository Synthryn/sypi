import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

const MESSAGE_HOOK = "secrets-message";
const TOOL_HOOK = "secrets-tool";
export const HOOKS = [MESSAGE_HOOK, TOOL_HOOK];

const hook = (
  id: string,
  phase: "message.before_request" | "tool.before_effect",
  extra: { includeResults?: true } = {},
): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  ...extra,
});

/** The message hook opts in to tool results, which it hides; the tool hook restores placeholders. */
export const declarations: readonly ContributionDescriptor[] = [
  hook(MESSAGE_HOOK, "message.before_request", { includeResults: true }),
  hook(TOOL_HOOK, "tool.before_effect"),
];
