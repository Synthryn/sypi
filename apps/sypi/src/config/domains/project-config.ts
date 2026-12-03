import { boolSetting, sensitive, type SettingDefinition } from "../registry.ts";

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

export const PROJECT_CONFIG_SETTINGS = [projectWalkUp];

export interface ProjectConfig {
  readonly walkUp: boolean;
}

export const projectConfig = (get: <T>(definition: SettingDefinition<T>) => T): ProjectConfig => ({
  walkUp: get(projectWalkUp),
});
