import { boolSetting, type SettingDefinition } from "../registry.ts";

const gitEnabled = boolSetting({
  id: "git.enabled",
  default: true,
  description:
    "Let the client read git: the branch and changes in the status line, home and project list, the file tree's git markers and ignore rules, the composer's `@` file list and the pull request segment. Off, none of these runs a git command or shows git data.",
  ui: { tab: "Behaviour", group: "Git", label: "Git integration" },
});

export const GIT_SETTINGS = [gitEnabled] as const;

export interface GitConfig {
  readonly enabled: boolean;
}

export function gitConfig(get: <T>(definition: SettingDefinition<T>) => T): GitConfig {
  return { enabled: get(gitEnabled) };
}
