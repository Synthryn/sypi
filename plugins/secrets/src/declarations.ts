import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const HOOKS = ["secrets-message", "secrets-tool"];

const hook = (
  id: string,
  phase: "message.before_request" | "tool.before_effect",
  extra: { includeResults: true } | object = {},
): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  ...extra,
});

/** The message hook opts in to tool results, which it hides; the tool hook restores placeholders. */
export const declarations: readonly ContributionDescriptor[] = [
  hook(HOOKS[0] as string, "message.before_request", { includeResults: true }),
  hook(HOOKS[1] as string, "tool.before_effect"),
];
