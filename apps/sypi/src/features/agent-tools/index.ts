import type { RuntimeControl } from "../../runtime/control.ts";
import { askFeature } from "../ask/index.tsx";
import type { SettingChanges } from "../ask/setting-change.ts";
import type { ComposerSources } from "../composer/sources.ts";
import type { Feature } from "../feature.ts";
import { jobsFeature } from "../jobs/index.tsx";

/** The surfaces for what the agent's own tools hand to the person: its questions and its background jobs. */
export const agentToolFeatures = (deps: {
  readonly control: RuntimeControl;
  readonly changes?: SettingChanges | undefined;
  readonly sources?: ComposerSources | undefined;
}): Feature[] => [askFeature(deps), jobsFeature(deps)];
