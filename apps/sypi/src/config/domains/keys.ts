import { textSetting } from "../registry.ts";

const key = (id: string, value: string, description: string, name: string) =>
  textSetting({
    id: `keys.${id}`,
    default: value,
    description,
    ui: { tab: "Keys", group: "Global", label: name },
    hot: false,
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
