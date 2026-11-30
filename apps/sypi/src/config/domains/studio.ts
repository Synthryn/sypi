import { join } from "node:path";
import {
  boolSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (group: string, label: string) => ({ tab: "Appearance", group, label });

export const studioNudge = intSetting({
  id: "studio.nudge",
  default: 5,
  min: 1,
  max: 50,
  description:
    "Percent of lightness one Lighter or Darker press moves the colour in the theme studio.",
  ui: ui("Theme studio", "Lightness step (%)"),
});
export const studioHueStep = intSetting({
  id: "studio.hueStep",
  default: 15,
  min: 1,
  max: 180,
  description:
    "Degrees one Hue press turns the colour around the colour wheel in the theme studio.",
  ui: ui("Theme studio", "Hue step (degrees)"),
});
export const studioApplyLive = boolSetting({
  id: "studio.applyLive",
  default: false,
  description:
    "Draw the whole app in the colours being edited as they change. Off keeps the app as it is and shows the edit in the preview only; saving always switches to the saved theme.",
  ui: ui("Theme studio", "Apply edits to the app live"),
});
export const studioWidth = intSetting({
  id: "studio.width",
  default: 116,
  min: 60,
  max: 300,
  description: "Width of the theme studio in columns (never wider than the window).",
  ui: ui("Theme studio look", "Width"),
});
export const studioStackBelow = intSetting({
  id: "studio.stackBelow",
  default: 100,
  min: 40,
  max: 300,
  description: "Studios narrower than this draw the preview under the editor instead of beside it.",
  ui: ui("Theme studio look", "Stack preview below (columns)"),
});
export const studioExportDirectory = sensitive(
  textSetting({
    id: "studio.exportDirectory",
    default: "",
    empty: true,
    description:
      "Folder a shareable theme file is exported to; empty means <home>/theme-exports. Keep it apart from the user themes folder, which loads every file in it.",
    ui: ui("Theme studio", "Export folder"),
  }),
);

const TEXT = textTable(
  "studio",
  { tab: "Appearance", group: "Theme studio text" },
  {
    title: ["Theme studio", "Title", "Heading of the theme studio."],
    nameLabel: ["Name", "Name label", "Label of the theme name field."],
    baseLabel: [
      "Based on {base}",
      "Base line",
      "Names the theme the edits sit on; {base} is its name.",
    ],
    colourLabel: ["Colour", "Colour label", "Label of the colour field of the selected token."],
    fileLabel: ["File", "File label", "Label of the path field used by Export and Import."],
    groupSurface: ["Surface", "Surface group", "Group of the backgrounds, borders and selection."],
    groupText: ["Text", "Text group", "Group of the text colours."],
    groupAccent: ["Accent", "Accent group", "Group of the accent and focus colours."],
    groupStatus: [
      "Status",
      "Status group",
      "Group of the success, warning, danger and info colours.",
    ],
    groupSyntax: ["Syntax", "Syntax group", "Group of the colours code highlighting is drawn in."],
    groupDiff: ["Diff", "Diff group", "Group of the colours of added and removed rows."],
    noteKeywords: [
      "keywords, types",
      "Keywords note",
      "Says what the accent colour paints in code.",
    ],
    noteStrings: [
      "strings, attributes",
      "Strings note",
      "Says what the focus colour paints in code.",
    ],
    noteNumbers: [
      "numbers, constants",
      "Numbers note",
      "Says what the danger colour paints in code.",
    ],
    noteComments: [
      "comments, punctuation",
      "Comments note",
      "Says what the secondary text colour paints in code.",
    ],
    notePlain: ["plain code", "Plain code note", "Says what the main text colour paints in code."],
    noteAdded: ["added rows", "Added rows note", "Says what the success tint paints in a diff."],
    noteRemoved: [
      "removed rows",
      "Removed rows note",
      "Says what the danger tint paints in a diff.",
    ],
    noteWarningSoft: ["warning rows", "Warning rows note", "Says what the warning tint paints."],
    noteInfoSoft: ["info rows", "Info rows note", "Says what the info tint paints."],
    lighten: ["Lighter", "Lighter button", "Label of the button that lightens the colour."],
    darken: ["Darker", "Darker button", "Label of the button that darkens the colour."],
    hueDown: ["Hue \u2212", "Hue down button", "Label of the button that turns the hue back."],
    hueUp: ["Hue +", "Hue up button", "Label of the button that turns the hue forward."],
    scheme: [
      "Scheme: {scheme}",
      "Scheme button",
      "Label of the button that flips between a dark and a light palette; {scheme} is the current one.",
    ],
    schemeDark: ["dark", "Dark word", "Names the dark scheme."],
    schemeLight: ["light", "Light word", "Names the light scheme."],
    reset: [
      "Reset",
      "Reset button",
      "Label of the button that returns a token to what its base gives.",
    ],
    derive: [
      "From accent",
      "Derive button",
      "Label of the button that builds the surfaces from the accent colour.",
    ],
    save: [
      "Save",
      "Save button",
      "Label of the button that writes the theme file and switches to it.",
    ],
    export: ["Export", "Export button", "Label of the button that writes a shareable theme file."],
    import: [
      "Import",
      "Import button",
      "Label of the button that loads a shared theme file into the editor.",
    ],
    remove: ["Delete", "Delete button", "Label of the button that deletes the saved user theme."],
    duplicate: [
      "Duplicate",
      "Duplicate button",
      "Label of the button that turns the edit into a new theme of the same colours.",
    ],
    copyName: [
      "{name} copy",
      "Copy name",
      "Name a duplicated theme starts with; {name} is the theme it was copied from.",
    ],
    resetBuiltin: [
      "Reset to built-in",
      "Reset button",
      "Label of the button that deletes your edits of a built-in theme.",
    ],
    confirmReset: [
      "Reset for good?",
      "Confirm reset button",
      "Label of the reset button after it was pressed once.",
    ],
    resetDone: [
      "{name} is back to the built-in theme",
      "Reset notice",
      "Shown after a built-in theme's edits were deleted; {name} is the theme.",
    ],
    confirmRemove: [
      "Delete for good?",
      "Confirm delete button",
      "Label of the delete button after it was pressed once.",
    ],
    close: ["Close", "Close button", "Label of the button that closes the studio."],
    hint: [
      "\u2191\u2193 token  PgUp/PgDn lighter/darker  Ctrl+\u2190/\u2192 hue  Ctrl+R reset  Ctrl+S save  Esc close",
      "Key hints",
      "Hint line under the studio; empty hides it.",
    ],
    contrastOk: [
      "Every text pair reaches AA",
      "Contrast ok line",
      "Shown when no text pair is below the minimum.",
    ],
    contrastCount: [
      "Text pairs below AA: {n}",
      "Contrast count line",
      "Shown when text pairs are below the minimum; {n} is the count.",
    ],
    pairLine: [
      "{text} on {ground}  {ratio}",
      "Pair line",
      "One checked pair of the selected token; {text}, {ground} and {ratio}.",
    ],
    noPairs: [
      "No text pair is checked for this token.",
      "No pairs line",
      "Shown for a token that no text sits on.",
    ],
    editedMark: ["\u2022", "Edited mark", "Marks a token the theme sets itself."],
    warnMark: ["!", "Warning mark", "Marks a token that is part of a pair below AA."],
    derivedNote: ["derived", "Derived note", "Shown for a token that follows from the others."],
    editedNote: ["edited", "Edited note", "Shown for a token the theme sets itself."],
    invalidColour: [
      "{value} is not a #rrggbb colour",
      "Invalid colour notice",
      "Shown when the colour field holds no colour; {value} is what was typed.",
    ],
    nameRequired: [
      "Give the theme a name first",
      "Name required notice",
      "Shown when saving without a name.",
    ],
    builtinRefused: [
      "{id} is a built-in theme; pick another name",
      "Built-in refused notice",
      "Shown when the name would replace a built-in theme; {id} is the id.",
    ],
    exists: [
      "{id} already exists; pick another name",
      "Exists notice",
      "Shown when the name is the id of another saved theme; {id} is the id.",
    ],
    saved: ["Saved {name} to {file}", "Saved notice", "Shown after saving; {name} and {file}."],
    exported: [
      "Exported to {file}",
      "Exported notice",
      "Shown after exporting; {file} is the path.",
    ],
    imported: [
      "Imported {name}; Save keeps it",
      "Imported notice",
      "Shown after importing; {name} is the theme name.",
    ],
    deleted: [
      "Deleted {name}",
      "Deleted notice",
      "Shown after deleting; {name} is the theme name.",
    ],
    notSaved: [
      "Nothing saved to delete",
      "Nothing to delete notice",
      "Shown when deleting a theme that was never saved.",
    ],
    failed: ["{reason}", "Failure notice", "Shown when an action fails; {reason} says why."],
    previewTitle: ["Preview", "Preview title", "Heading of the preview pane."],
    previewUser: [
      "Refactor the parser to stream tokens",
      "Sample user message",
      "User message drawn in the preview.",
    ],
    previewAssistant: [
      "I will split the lexer from the parser.",
      "Sample reply",
      "Assistant reply drawn in the preview.",
    ],
    previewThinking: [
      "Thinking about edge cases",
      "Sample thinking",
      "Secondary line drawn in the preview.",
    ],
    previewTool: ["read src/lexer.ts", "Sample tool", "Tool card title drawn in the preview."],
    previewWarning: [
      "Large file, only the first part was read",
      "Sample warning",
      "Warning line drawn in the preview.",
    ],
    previewDanger: [
      "Command failed with exit code 1",
      "Sample failure",
      "Failure line drawn in the preview.",
    ],
    previewCode: [
      "function add(a: number, b: number) {\n  return a + b; // sum\n}",
      "Sample code",
      "Code drawn in the preview, one line per row.",
    ],
    previewDiff: [
      "@@ -1,3 +1,3 @@\n function add(a, b) {\n-  return a - b;\n+  return a + b;\n }",
      "Sample diff",
      "Unified diff drawn in the preview, one line per row.",
    ],
    previewPrimary: ["Approve", "Primary sample button", "Label of the sample primary button."],
    previewSoft: ["Always", "Soft sample button", "Label of the sample soft button."],
    previewSecondary: [
      "Details",
      "Secondary sample button",
      "Label of the sample secondary button.",
    ],
    previewDeny: ["Deny", "Danger sample button", "Label of the sample danger button."],
  },
);

export const STUDIO_SETTINGS = [
  studioNudge,
  studioHueStep,
  studioApplyLive,
  studioWidth,
  studioStackBelow,
  studioExportDirectory,
  ...Object.values(TEXT),
];

export interface StudioConfig {
  readonly nudge: number;
  readonly hueStep: number;
  readonly applyLive: boolean;
  readonly width: number;
  readonly stackBelow: number;
  /** Absolute folder; the default sits under the SyPi home. */
  readonly exportDirectory: string;
  readonly text: TextValues<typeof TEXT>;
}

export function studioConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
  home: string,
): StudioConfig {
  const exportDirectory = get(studioExportDirectory);
  return {
    nudge: get(studioNudge),
    hueStep: get(studioHueStep),
    applyLive: get(studioApplyLive),
    width: get(studioWidth),
    stackBelow: get(studioStackBelow),
    exportDirectory: exportDirectory === "" ? join(home, "theme-exports") : exportDirectory,
    text: textValues(TEXT, get),
  };
}
