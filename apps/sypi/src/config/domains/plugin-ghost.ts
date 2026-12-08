import { boolSetting } from "../registry.ts";

export const composerGhostText = boolSetting({
  id: "composer.ghostText",
  default: true,
  description:
    "Let a package offer one suggested message in the empty message box, shown dimmed, or finish the word you are typing. Tab accepts it; typing anything dismisses it.",
  ui: { tab: "Composer", group: "Suggestions", label: "Suggested message in the box" },
});

export const PLUGIN_GHOST_SETTINGS = [composerGhostText] as const;
