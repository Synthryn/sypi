import type { RuntimeControl } from "../../runtime/control.ts";
import { askFeature } from "../ask/index.tsx";
import type { Feature } from "../feature.ts";
import { jobsFeature } from "../jobs/index.tsx";

/** The surfaces for what the agent's own tools hand to the person: its questions and its background jobs. */
export const agentToolFeatures = (deps: { readonly control: RuntimeControl }): Feature[] => [
  askFeature(deps),
  jobsFeature(deps),
];
