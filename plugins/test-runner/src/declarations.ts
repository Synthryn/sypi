import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { viewDeclaration } from "./panel.ts";

const json = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
export const HOOK = "tests-model";
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "tests",
    name: "tests",
    description: manifest.commands[0]?.description ?? "Run the project's tests",
    handler: json("tests"),
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  manifest.tools[0] as ContributionDescriptor,
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: "model.before_request",
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
];
