import type { SettingDefinition, ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const TEXTS = {
  keyStatusline: ["alt+s", "Status line editor key", "Opens the status line editor."],
  keyThemes: ["alt+t", "Themes editor key", "Opens the themes and appearance editor."],
  keyKeymap: ["alt+shift+k", "Key binding editor key", "Opens the key binding editor."],
  titleStatusline: ["Status line", "Status line title", "Heading of the status line editor."],
  titleThemes: ["Themes and appearance", "Themes title", "Heading of the themes editor."],
  titleKeymap: ["Key bindings", "Key bindings title", "Heading of the key binding editor."],
  groupLeft: ["Left", "Left group", "Heading of the left status line group."],
  groupCenter: ["Centre", "Centre group", "Heading of the centre status line group."],
  groupRight: ["Right", "Right group", "Heading of the right status line group."],
  groupHidden: ["Hidden", "Hidden group", "Heading of the hidden status line segments."],
  preview: ["Preview", "Preview heading", "Heading of the live preview line."],
  previewNarrow: [
    "Preview on a phone ({columns} columns)",
    "Narrow preview heading",
    "Heading of the narrow preview; {columns} stands for the width it is drawn at.",
  ],
  layoutAt: [
    "Your {columns}×{rows} terminal with these settings:",
    "Layout preview line",
    "Over the layout preview; {columns} and {rows} are the terminal's size.",
  ],
  layoutFullOnly: [
    "This panel layout is previewed in Full. Switch the interface to Full to see it.",
    "Layout preview in other interfaces",
    "Shown instead of the layout preview when the interface is not Full.",
  ],
  layoutHeader: ["Header", "Header region", "The header in the layout preview."],
  layoutHeaderCompact: [
    "Header, one tight row",
    "Compact header region",
    "The header in the layout preview when the terminal is narrower than the compact width.",
  ],
  layoutSidebar: ["Sidebar", "Sidebar region", "A sidebar in the layout preview."],
  layoutWidth: [
    "{columns} columns",
    "Sidebar width line",
    "Under a sidebar's name in the layout preview; {columns} is its width.",
  ],
  layoutTranscript: [
    "Transcript, at least {rows} rows",
    "Transcript region",
    "The transcript in the layout preview; {rows} is the height it keeps.",
  ],
  layoutTodos: [
    "Todos, up to {rows} rows",
    "Todos region",
    "The todo stack in the layout preview; {rows} is its tallest.",
  ],
  layoutTodoSummary: [
    "Todos, one-line summary",
    "Todo summary region",
    "The todo stack in the layout preview when the terminal is narrower than the summary width.",
  ],
  layoutApproval: [
    "Approval panel, {min} to {max} rows",
    "Approval region",
    "The approval panel in the layout preview; {min} and {max} are its heights.",
  ],
  layoutComposer: ["Composer", "Composer region", "The composer in the layout preview."],
  layoutLeftHidden: [
    "Left sidebar: hidden below {columns} columns.",
    "Left sidebar hidden note",
    "Under the layout preview when the terminal is too narrow for the left sidebar.",
  ],
  layoutRightHidden: [
    "Right sidebar: hidden below {columns} columns.",
    "Right sidebar hidden note",
    "Under the layout preview when the terminal is too narrow for the right sidebar.",
  ],
  layoutCondensed: [
    "Todos and intent line: hidden below {rows} rows.",
    "Condensed note",
    "Under the layout preview when the terminal is shorter than the condense height.",
  ],
  presets: ["Presets", "Presets heading", "Heading of the status line presets."],
  moreSettings: [
    "Colours, icons, density and narrow layout are in Settings > Appearance > Status line.",
    "More settings note",
    "Points at the status line settings the editor does not stage itself.",
  ],
  priority: ["priority", "Priority word", "Names a segment's truncation priority."],
  keyMoveLeft: ["shift+left", "Move to previous group key", "Moves a segment toward Left."],
  keyMoveRight: ["shift+right", "Move to next group key", "Moves a segment toward Hidden."],
  keyMoveUp: ["shift+up", "Move up key", "Moves a segment earlier in its group."],
  keyMoveDown: ["shift+down", "Move down key", "Moves a segment later in its group."],
  keyPriorityUp: ["alt+up", "Raise priority key", "Makes a segment survive longer."],
  keyPriorityDown: ["alt+down", "Lower priority key", "Makes a segment drop sooner."],
  buttonLeft: ["Left", "Move left button", "Button moving a segment toward Left."],
  buttonRight: ["Right", "Move right button", "Button moving a segment toward Hidden."],
  buttonUp: ["Up", "Move up button", "Button moving a segment earlier."],
  buttonDown: ["Down", "Move down button", "Button moving a segment later."],
  hintStatusline: [
    "Up/Down choose  {moveLeft}/{moveRight} change group  {moveUp}/{moveDown} reorder  {priorityUp}/{priorityDown} priority  Esc back",
    "Status line hints",
    "Key hints of the status line editor; {moveUp}, {priorityUp} and the other names become the keys set for them.",
  ],
  hintThemes: [
    "Type to search  Up/Down preview  Enter keep  {editTheme} edit{newTheme}  Left/Right option  Esc back",
    "Themes hints",
    "Key hints of the themes editor.",
  ],
  hintKeymap: [
    "Up/Down choose  Enter rebind  {reset} restores the default  Esc back",
    "Key binding hints",
    "Key hints of the key binding editor; {reset} becomes the settings page's reset key.",
  ],
  capture: [
    "Press the new keys (Esc cancels)",
    "Capture prompt",
    "Shown while waiting for a new chord.",
  ],
  conflict: [
    "{keys} already runs {action}",
    "Conflict notice",
    "Shown when a chord is taken; {keys} and {action} stand for the chord and the other action.",
  ],
  swapHint: [
    "press {swap} to swap, anything else to cancel",
    "Swap hint",
    "Follows the conflict notice; {swap} stands for the swap key.",
  ],
  keySwap: ["ctrl+w", "Swap key", "Confirms taking a chord from another action."],
  unbound: ["unbound", "Unbound word", "Shown for an action without keys."],
  changed: ["changed", "Changed word", "Marks an action whose keys you changed."],
  fromPreset: [
    "preset",
    "Preset word",
    "Marks an action whose keys come from the key preset, not from you or the shipped defaults.",
  ],
  lostKeys: [
    "conflict: {keys}",
    "Lost keys note",
    "Shown on an action that asked for keys another action holds; {keys} stands for them.",
  ],
  densityLabel: ["Density", "Density label", "Names the density option."],
  asciiLabel: ["ASCII mode", "ASCII label", "Names the ASCII option."],
  contrastLabel: ["High contrast", "Contrast label", "Names the high contrast option."],
  on: ["on", "On word", "Shown for an enabled option."],
  off: ["off", "Off word", "Shown for a disabled option."],
  dark: ["Dark", "Dark heading", "Heading of the dark themes in the themes editor."],
  light: ["Light", "Light heading", "Heading of the light themes in the themes editor."],
  searchThemes: [
    "Search themes",
    "Theme search placeholder",
    "Placeholder of the search field while the themes editor is open.",
  ],
  noThemes: ["No theme matches", "No themes line", "Shown when the search finds no theme."],
  edited: ["edited", "Edited word", "Marks a built-in theme you changed."],
  yours: ["yours", "Yours word", "Marks a theme you made."],
  keyEditTheme: [
    "alt+shift+i",
    "Edit theme key",
    "Edits the theme under the cursor in the theme studio.",
  ],
  keyNewTheme: [
    "ctrl+n",
    "New theme key",
    "Starts a new theme from the one under the cursor in the theme studio.",
  ],
  buttonEditTheme: [
    "Edit theme",
    "Edit theme button",
    "Button editing the theme under the cursor.",
  ],
  buttonNewTheme: [
    "New theme",
    "New theme button",
    "Button starting a new theme from the one under the cursor.",
  ],
  options: [
    "Options",
    "Options heading",
    "Heading of the appearance options in the themes editor.",
  ],
  hintList: [
    "Up/Down choose  Enter or Space turn on or off  {moveUp}/{moveDown} reorder  Esc back",
    "List hints",
    "Key hints of the editor for a list of choices.",
  ],
  hintLimits: [
    "Up/Down choose  Right more  Left fewer, below the lowest removes the cap  Esc back",
    "Limits hints",
    "Key hints of the per-provider limits editor.",
  ],
  buttonToggle: ["Turn on/off", "Toggle button", "Button turning a listed choice on or off."],
  buttonMore: ["More", "More button", "Button raising a provider's cap."],
  buttonFewer: ["Fewer", "Fewer button", "Button lowering a provider's cap."],
  noCap: ["no cap", "No cap word", "Shown for a provider without a limit of its own."],
  wordOn: ["on", "On word", "Marks a listed choice that is on."],
  wordOff: ["off", "Off word", "Marks a listed choice that is off."],
  staged: ["selected", "Selected word", "Marks the theme kept in this editor."],
  noTerminal: [
    "needs a newer SyTUI",
    "Terminal unavailable note",
    "Marks the Terminal theme where SyTUI cannot read the terminal's colours.",
  ],
} as const;

export type EditorsConfig = TextValues<typeof TEXTS>;

const DEFINED = textTable("editors", { group: "Editors" }, TEXTS);

export const EDITORS_SETTINGS: readonly SettingDefinition<string>[] = Object.values(DEFINED);

export function editorsConfig(get: ReadSetting): EditorsConfig {
  return textValues(DEFINED, get);
}
