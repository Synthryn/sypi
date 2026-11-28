import type { ContributionDescriptor } from "sypi/sdk/contributions";

export const commandHandler = {
  id: "revert-hunk",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "revert-hunk",
    name: "revert-hunk",
    description: "Undo one change in a file after you approve it (used by the Review changes page)",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
];
