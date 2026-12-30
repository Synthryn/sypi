import { intSetting, textSetting, type SettingDefinition, type ReadSetting } from "../registry.ts";

/** One chord, or a sequence of them separated by spaces (`ctrl+k ctrl+t`). */
const CHORD =
  /^(?:(?:ctrl|alt|shift|super|cmd)\+)*[a-z0-9,.]+(?: +(?:(?:ctrl|alt|shift|super|cmd)\+)*[a-z0-9,.]+)*$/iu;

const key = (
  id: string,
  value: string,
  description: string,
  name: string,
  group = "Global",
  unbindable = value === "",
) =>
  textSetting({
    id: `keys.${id}`,
    default: value,
    description,
    ui: { tab: "Keys", group, label: name },
    chord: true,
    ...(unbindable
      ? {
          empty: true,
          pattern: CHORD,
          expect: "a key chord such as alt+shift+k, a sequence such as f9 k, or empty",
        }
      : {}),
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
  "alt+shift+f",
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
export const keyFocus = key(
  "focus",
  "alt+z",
  "Focus mode: hide the chrome and centre the conversation.",
  "Focus mode",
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

const ACTION_KEYS = {
  planToggle: key(
    "planToggle",
    "alt+shift+p",
    "Turn plan mode on, or off again.",
    "Plan mode",
    "Actions",
    true,
  ),
  thinkingToggle: key(
    "thinkingToggle",
    "",
    "Show or hide the model's thinking in the conversation (the Hide thinking setting). Unbound by default.",
    "Thinking",
    "Actions",
    true,
  ),
  toolActivity: key(
    "toolActivity",
    "",
    "Cycle how much of each tool call the conversation shows: detailed, short, hidden. Unbound by default.",
    "Tool activity",
    "Actions",
    true,
  ),
  suspend: key(
    "suspend",
    "ctrl+z",
    "Suspend the client to the shell; fg brings it back. In the composer it suspends only with nothing typed: with a draft, Ctrl+Z undoes. Not on Windows.",
    "Suspend",
    "Actions",
    true,
  ),
  editDraft: key(
    "editDraft",
    "alt+e",
    "Edit the draft in the program $VISUAL or $EDITOR names; the text comes back when it closes.",
    "Edit draft in editor",
    "Actions",
    true,
  ),
  scrollTop: key(
    "scrollTop",
    "ctrl+home",
    "Scroll the conversation to the first message.",
    "Scroll to top",
    "Scrolling",
    true,
  ),
  scrollLineUp: key(
    "scrollLineUp",
    "alt+shift+up",
    "Scroll the conversation up by one step (Scroll step in the key presets).",
    "Scroll up",
    "Scrolling",
    true,
  ),
  scrollLineDown: key(
    "scrollLineDown",
    "alt+shift+down",
    "Scroll the conversation down by one step (Scroll step in the key presets).",
    "Scroll down",
    "Scrolling",
    true,
  ),
  scrollPageUp: key(
    "scrollPageUp",
    "pageup",
    "Scroll the conversation up by a page, also while typing.",
    "Scroll up a page",
    "Scrolling",
    true,
  ),
  scrollPageDown: key(
    "scrollPageDown",
    "pagedown",
    "Scroll the conversation down by a page, also while typing.",
    "Scroll down a page",
    "Scrolling",
    true,
  ),
  scrollHalfPageUp: key(
    "scrollHalfPageUp",
    "alt+shift+pageup",
    "Scroll the conversation up by half a page.",
    "Scroll up half a page",
    "Scrolling",
    true,
  ),
  scrollHalfPageDown: key(
    "scrollHalfPageDown",
    "alt+shift+pagedown",
    "Scroll the conversation down by half a page.",
    "Scroll down half a page",
    "Scrolling",
    true,
  ),
} as const;

const chordWait = { tab: "Keys", group: "Key sequences" };
const chordTimeoutMs = intSetting({
  id: "keys.chordTimeoutMs",
  default: 1000,
  min: 0,
  max: 60_000,
  description: "Milliseconds a key sequence waits for its next key; 0 waits for it.",
  ui: { ...chordWait, label: "Key sequence wait" },
});
const chordHint = textSetting({
  id: "keys.chordHint",
  default: "{keys} … waiting for the next key",
  description:
    "Shown while a key sequence waits; {keys} is what was pressed. Needs a SyTUI that reports it.",
  ui: { ...chordWait, label: "Waiting text" },
});

export const KEY_ACTION_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(ACTION_KEYS),
  chordTimeoutMs,
  chordHint,
];

export type KeyActionChords = { readonly [K in keyof typeof ACTION_KEYS]: string } & {
  readonly chordTimeoutMs: number;
  readonly chordHint: string;
};

export function keyActionChords(get: ReadSetting): KeyActionChords {
  const chords = Object.fromEntries(
    Object.entries(ACTION_KEYS).map(([name, definition]) => [name, get(definition)]),
  ) as Record<keyof typeof ACTION_KEYS, string>;
  return { ...chords, chordTimeoutMs: get(chordTimeoutMs), chordHint: get(chordHint) };
}
