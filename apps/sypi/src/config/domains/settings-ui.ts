import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

const label = (key: string, value: string, name: string, description: string, empty = false) =>
  textSetting({
    id: `settingsUi.${key}`,
    default: value,
    empty,
    description,
    ui: ui("Settings page", name),
  });
const chord = (key: string, value: string, name: string, description: string) =>
  textSetting({
    id: `settingsUi.${key}`,
    default: value,
    empty: true,
    description,
    ui: ui("Settings page keys", name),
    chord: true,
  });
const flag = (key: string, value: boolean, name: string, description: string) =>
  boolSetting({
    id: `settingsUi.${key}`,
    default: value,
    description,
    ui: ui("Settings page", name),
  });

const settingsUiTitle = label("title", "Settings", "Title", "Heading of the Settings page.");
const settingsUiPlaceholder = label(
  "placeholder",
  "Search settings",
  "Search hint",
  "Hint in the Settings search field.",
);
const settingsUiZenPlaceholder = label(
  "zenPlaceholder",
  "Search all settings",
  "Zen search hint",
  "Hint in the Settings search field in the Zen and Minimal layouts.",
);
const settingsUiSave = label("save", "Save", "Save button", "Writes the staged changes.");
const settingsUiRevert = label("revert", "Revert", "Revert button", "Drops every staged change.");
const settingsUiReset = label(
  "reset",
  "Reset",
  "Reset button",
  "Stages the selected setting back to its default.",
);
const settingsUiClose = label("close", "Close", "Close button", "Leaves the Settings page.");
const settingsUiDefault = label(
  "defaultLabel",
  "default",
  "Default word",
  "Names a value's built-in default.",
);
const settingsUiSetIn = label(
  "setIn",
  "set in",
  "Provenance word",
  "Introduces the layer and file a value comes from.",
);
const settingsUiParents = label(
  "parentFiles",
  "read from parent folders:",
  "Parent config word",
  "Introduces the config files read from folders above the workspace.",
);
const settingsUiRestart = label(
  "restart",
  "restart needed",
  "Restart notice",
  "Marks a setting that applies only after a restart.",
);
const settingsUiUnsaved = label(
  "unsaved",
  "unsaved",
  "Unsaved marker",
  "Marks a setting with a staged change.",
);
const settingsUiSaved = label(
  "saved",
  "Saved",
  "Saved notice",
  "Shown after the changes were written.",
);
const settingsUiDiscard = label(
  "discard",
  "Unsaved changes: press the close key again to discard them",
  "Discard notice",
  "Shown when closing with staged changes.",
);
const settingsUiNoMatches = label(
  "noMatches",
  "No setting matches",
  "No matches notice",
  "Shown when the search finds nothing.",
);
const settingsUiCapture = label(
  "capture",
  "Press the new key (Esc cancels)",
  "Key capture hint",
  "Shown in the search field while a key binding waits for its new key.",
);
const settingsUiBlocked = label(
  "blocked",
  "Fix or cancel the open edit before saving",
  "Blocked-save notice",
  "Shown when saving while an edit holds an invalid value.",
);
const settingsUiWidth = intSetting({
  id: "settingsUi.contentColumns",
  default: 89,
  min: 40,
  max: 400,
  description:
    "Widest the settings list grows, in terminal columns, so descriptions wrap next to their control on a wide window.",
  ui: ui("Settings page", "Content width"),
});
const settingsUiDescriptions = flag(
  "descriptions",
  true,
  "Show descriptions",
  "Show each setting's description under it.",
);
const settingsUiDefaults = flag(
  "defaults",
  true,
  "Show defaults",
  "Show each setting's built-in default.",
);
const settingsUiDetail = flag(
  "detail",
  false,
  "Show detail line",
  "Show the selected setting's id, where it is set and its default under the list.",
);
const settingsUiHints = label(
  "hints",
  "",
  "Hints",
  "Key hints under the list; empty hides them.",
  true,
);
const settingsUiKeySave = chord("keySave", "ctrl+s", "Save key", "Writes staged changes.");
const settingsUiKeyReset = chord(
  "keyReset",
  "ctrl+r",
  "Reset key",
  "Stages the selected setting's default.",
);
const settingsUiKeyRevert = chord(
  "keyRevert",
  "ctrl+u",
  "Revert key",
  "Drops every staged change. A line edit in the search field stays the field's, so this key acts outside it.",
);
const settingsUiKeyScope = chord(
  "keyScope",
  "ctrl+l",
  "Target layer key",
  "Switches the selected setting between the global and project file.",
);

export const SETTINGS_UI_SETTINGS = [
  settingsUiTitle,
  settingsUiPlaceholder,
  settingsUiZenPlaceholder,
  settingsUiSave,
  settingsUiRevert,
  settingsUiReset,
  settingsUiClose,
  settingsUiDefault,
  settingsUiSetIn,
  settingsUiParents,
  settingsUiRestart,
  settingsUiUnsaved,
  settingsUiSaved,
  settingsUiDiscard,
  settingsUiNoMatches,
  settingsUiCapture,
  settingsUiBlocked,
  settingsUiWidth,
  settingsUiDescriptions,
  settingsUiDefaults,
  settingsUiDetail,
  settingsUiHints,
  settingsUiKeySave,
  settingsUiKeyReset,
  settingsUiKeyRevert,
  settingsUiKeyScope,
] as const;

export interface SettingsUiConfig {
  readonly title: string;
  readonly placeholder: string;
  readonly zenPlaceholder: string;
  readonly save: string;
  readonly revert: string;
  readonly reset: string;
  readonly hints: string;
  readonly close: string;
  readonly defaultLabel: string;
  readonly setIn: string;
  readonly parentFiles: string;
  readonly restart: string;
  readonly unsaved: string;
  readonly saved: string;
  readonly discard: string;
  readonly noMatches: string;
  readonly capture: string;
  readonly blocked: string;
  readonly contentColumns: number;
  readonly descriptions: boolean;
  readonly defaults: boolean;
  readonly detail: boolean;
  readonly keySave: string;
  readonly keyReset: string;
  readonly keyRevert: string;
  readonly keyScope: string;
}

export function settingsUiConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): SettingsUiConfig {
  return {
    title: get(settingsUiTitle),
    placeholder: get(settingsUiPlaceholder),
    zenPlaceholder: get(settingsUiZenPlaceholder),
    save: get(settingsUiSave),
    revert: get(settingsUiRevert),
    reset: get(settingsUiReset),
    hints: get(settingsUiHints),
    close: get(settingsUiClose),
    defaultLabel: get(settingsUiDefault),
    setIn: get(settingsUiSetIn),
    parentFiles: get(settingsUiParents),
    restart: get(settingsUiRestart),
    unsaved: get(settingsUiUnsaved),
    saved: get(settingsUiSaved),
    discard: get(settingsUiDiscard),
    noMatches: get(settingsUiNoMatches),
    capture: get(settingsUiCapture),
    blocked: get(settingsUiBlocked),
    contentColumns: get(settingsUiWidth),
    descriptions: get(settingsUiDescriptions),
    defaults: get(settingsUiDefaults),
    detail: get(settingsUiDetail),
    keySave: get(settingsUiKeySave),
    keyReset: get(settingsUiKeyReset),
    keyRevert: get(settingsUiKeyRevert),
    keyScope: get(settingsUiKeyScope),
  };
}
