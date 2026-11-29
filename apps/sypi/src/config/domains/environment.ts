import {
  MULTIPLEXER_SETTINGS,
  multiplexersConfig,
  type MultiplexersConfig,
} from "./multiplexers.ts";
import { choiceSetting, textSetting, type SettingDefinition } from "../registry.ts";

export const environmentCopyOnSelect = choiceSetting({
  id: "environment.copyOnSelect",
  default: "auto",
  options: ["auto", "on", "off"] as const,
  description:
    "Copy the mouse selection to the clipboard when it ends (OSC 52, tmux and SSH aware). auto leaves it to hosts that copy themselves, such as tmux. Applies after the client remounts, which happens on change.",
  ui: { tab: "Behaviour", group: "Environment", label: "Copy on select" },
});
export const environmentSshLabel = textSetting({
  id: "environment.sshLabel",
  default: "ssh {host}",
  description: "Host segment text over SSH; {host} is this machine's name.",
  ui: { tab: "Text", group: "Environment", label: "SSH label" },
});

export const ENVIRONMENT_SETTINGS = [
  environmentCopyOnSelect,
  environmentSshLabel,
  ...MULTIPLEXER_SETTINGS,
] as const;

export interface EnvironmentConfig {
  readonly copyOnSelect: boolean | "auto";
  readonly sshLabel: string;
  readonly multiplexers: MultiplexersConfig;
}

export function environmentConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): EnvironmentConfig {
  const mode = get(environmentCopyOnSelect);
  return {
    copyOnSelect: mode === "auto" ? "auto" : mode === "on",
    sshLabel: get(environmentSshLabel),
    multiplexers: multiplexersConfig(get),
  };
}
