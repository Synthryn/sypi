import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const ui = (label: string) => ({ tab: "Behaviour", group: "Updates", label });

export const UPDATE_CHANNELS = ["stable", "beta"] as const;

const updateCheck = boolSetting({
  id: "update.check",
  default: true,
  description:
    "At most once a day, ask the project's release server (git.jarodschupp.com) which version is newest and show a toast when yours is older. Nothing is downloaded or installed; the toast names the command to upgrade yourself. Off makes no request. Offline mode also skips it.",
  ui: ui("Check for a new version"),
});
const updateChannel = choiceSetting({
  id: "update.channel",
  default: "stable",
  options: UPDATE_CHANNELS,
  description: "stable offers only releases; beta also offers pre-release builds.",
  ui: ui("Update channel"),
});
const updateLastCheck = intSetting({
  id: "update.lastCheck",
  default: 0,
  min: 0,
  max: Number.MAX_SAFE_INTEGER,
  scopes: ["global", "live"],
  internal: true,
  description:
    "When the last version check ran, in milliseconds since 1970. SyPi keeps it to check at most once a day.",
  ui: ui("Last check (kept by SyPi)"),
});
const startupChangelog = choiceSetting({
  id: "startup.changelog",
  default: "once",
  options: ["off", "once"] as const,
  description:
    "once shows one toast with the release notes address after SyPi was updated to a different version; off never does.",
  ui: ui("Release notes after an update"),
});
const startupLastVersion = textSetting({
  id: "startup.lastVersion",
  default: "",
  empty: true,
  scopes: ["global", "live"],
  internal: true,
  description: "The version that last started, kept by SyPi to notice an update.",
  ui: ui("Last started version (kept by SyPi)"),
});

export const UPDATE_SETTINGS = [
  updateCheck,
  updateChannel,
  updateLastCheck,
  startupChangelog,
  startupLastVersion,
];

export const updateDefinitions = {
  check: updateCheck,
  channel: updateChannel,
  lastCheck: updateLastCheck,
  changelog: startupChangelog,
  lastVersion: startupLastVersion,
};

export interface UpdateConfig {
  readonly check: boolean;
  readonly channel: (typeof UPDATE_CHANNELS)[number];
  readonly changelog: "off" | "once";
  /** Kept by SyPi; live so a settings reload shows what the last check and start wrote. */
  readonly lastCheck: number;
  readonly lastVersion: string;
}

export const updateConfig = (get: <T>(definition: SettingDefinition<T>) => T): UpdateConfig => ({
  check: get(updateCheck),
  channel: get(updateChannel),
  changelog: get(startupChangelog),
  lastCheck: get(updateLastCheck),
  lastVersion: get(startupLastVersion),
});
