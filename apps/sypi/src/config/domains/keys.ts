import { textSetting } from "../registry.ts";

const key = (id: string, value: string, description: string, name: string) =>
  textSetting({
    id: `keys.${id}`,
    default: value,
    description,
    ui: { tab: "Keys", group: "Global", label: name },
    hot: false,
    chord: true,
  });

export const keyThemeNext = key("themeNext", "ctrl+t", "Switch to the next theme.", "Next theme");
export const keyLazygit = key("lazygit", "alt+g", "Open the lazygit pane.", "Lazygit pane");
export const keyNvim = key(
  "nvim",
  "alt+v",
  "Open the Neovim pane on the latest file touched.",
  "Neovim pane",
);
export const keyPaneFullscreen = key(
  "paneFullscreen",
  "alt+f",
  "Make the open pane fill the conversation area, or put it back.",
  "Pane full screen",
);
export const keyAgents = key(
  "agents",
  "alt+a",
  "Open the live view of a subagent (the running one, else the newest).",
  "Subagent view",
);
export const keyAgentsStop = key(
  "agentsStop",
  "alt+x",
  "Stop the subagent open in the live view (else the running one); the others keep going.",
  "Stop subagent",
);
export const keyQuit = key("quit", "ctrl+q", "Quit the client.", "Quit");
export const keyZen = key(
  "zen",
  "alt+z",
  "Zen mode: hide the chrome and centre the conversation.",
  "Zen mode",
);
export const keySplit = key(
  "split",
  "alt+s",
  "Show or hide a second session beside the conversation.",
  "Split view",
);
export const keySplitWider = key(
  "splitWider",
  "alt+.",
  "Give the split view's second pane more room.",
  "Split view: wider",
);
export const keySplitNarrower = key(
  "splitNarrower",
  "alt+,",
  "Give the split view's second pane less room.",
  "Split view: narrower",
);
export const keyCheatsheet = key(
  "cheatsheet",
  "f1",
  "Open the keyboard shortcut sheet.",
  "Shortcut sheet",
);
