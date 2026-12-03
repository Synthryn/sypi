import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const COMMAND = "loop";

export const declarations: readonly ContributionDescriptor[] = manifest.commands.map(
  (command, position): ContributionDescriptor => ({
    kind: "command",
    contributionId: command.id,
    name: command.name,
    description: command.description,
    handler: { id: command.id, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position },
  }),
);
