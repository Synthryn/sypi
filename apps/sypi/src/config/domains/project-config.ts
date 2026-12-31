import { boolSetting, sensitive, type ReadSetting } from "../registry.ts";

export const PROJECT_WALK_UP_ID = "config.projectWalkUp";

// Trusted layers only: a repository's own file must not widen where its settings are read from.
const projectWalkUp = sensitive(
  boolSetting({
    id: PROJECT_WALK_UP_ID,
    default: true,
    description:
      "Also read `.sypi/*.toml` from the folders above the workspace, up to the repository root (up to your home folder when there is no repository); the nearest folder wins for each key. Files read this way follow the same rules as the workspace's: a setting a project file may not set is ignored there too. Off, only the workspace's own `.sypi` is read.",
    ui: { tab: "Behaviour", group: "Project config", label: "Read parent folders' config" },
  }),
);

// Trusted layers only: a repository must not switch off the question about itself.
export const requireTrust = sensitive(
  boolSetting({
    id: "workspace.requireTrust",
    default: false,
    description:
      "Ask before SyPi opens a folder for the first time. Until you answer yes, nothing starts there: no git command, no rule file, no plugin. A run with no terminal to ask in stops instead. Each folder is trusted by its own real path (a subfolder asks again); answers are kept in trust/folders.json in the SyPi home.",
    ui: { tab: "Behaviour", group: "Project config", label: "Ask before opening a new folder" },
  }),
);

export const PROJECT_CONFIG_SETTINGS = [projectWalkUp, requireTrust];

export interface ProjectConfig {
  readonly walkUp: boolean;
  readonly requireTrust: boolean;
}

export const projectConfig = (get: ReadSetting): ProjectConfig => ({
  walkUp: get(projectWalkUp),
  requireTrust: get(requireTrust),
});
