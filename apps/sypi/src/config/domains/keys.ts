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
export const keyQuit = key("quit", "ctrl+q", "Quit the client.", "Quit");
