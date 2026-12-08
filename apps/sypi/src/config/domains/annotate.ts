import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Annotations" } as const;

const enabled = boolSetting({
  id: "annotate.enabled",
  default: true,
  description:
    "Offer Annotate on messages and on the changes of the review page: pin a note to lines, collect the notes in a tray over the prompt and send them with it. Off hides every entry and discards the notes already pinned.",
  ui: { ...UI, label: "Annotations" },
});
const excerptLines = intSetting({
  id: "annotate.excerptLines",
  default: 3,
  min: 1,
  max: 50,
  description: "Most lines of the noted text quoted with a note in the block sent with the prompt.",
  ui: { ...UI, label: "Excerpt lines" },
});
const editorMaxRows = intSetting({
  id: "annotate.editorMaxRows",
  default: 10,
  min: 3,
  max: 60,
  description: "Most rows of the noted text the note editor shows before it scrolls.",
  ui: { ...UI, label: "Editor rows" },
});

const TEXT = textTable(
  "annotate",
  { tab: "Text", group: "Annotations" },
  {
    label: ["Annotate", "Action label", "Label of the menu item and buttons that pin a note."],
    title: ["Add a note", "Editor title", "Heading of the note editor."],
    linesPlaceholder: ["Lines (2 or 2-4)", "Lines placeholder", "Hint in the editor's line field."],
    notePlaceholder: ["Your note", "Note placeholder", "Hint in the editor's note field."],
    save: ["Add note", "Add button", "Button that adds the note to the tray."],
    cancel: ["Cancel", "Cancel button", "Button that closes the editor without a note."],
    badRange: [
      "Lines must be a number or a range inside 1-{count}.",
      "Bad lines",
      "Shown when the line field holds something else; {count} is the number of lines.",
    ],
    empty: ["Write a note first.", "Empty note", "Shown when Add note is pressed with no text."],
    tray: ["Notes ({count})", "Tray label", "Badge of the tray over the prompt; {count}."],
    chip: ["{source}: {note}", "Note row", "One note in the tray; {source} and {note}."],
    remove: ["x", "Remove button", "Button on a note row that removes it."],
    blockHeader: [
      "Notes on earlier text ({count}):",
      "Block heading",
      "First line of the block sent with the prompt; {count}.",
    ],
    blockSource: [
      "{n}. {source}",
      "Block source line",
      "Line naming what a note is about; {n} and {source}.",
    ],
    blockNote: ["Note: {note}", "Block note line", "Line holding the note itself; {note}."],
    blockMore: [
      "… {count} more lines",
      "Block cut",
      "Ends an excerpt cut at the excerpt limit; {count}.",
    ],
  },
);

export const ANNOTATE_SETTINGS: readonly SettingDefinition[] = [
  enabled,
  excerptLines,
  editorMaxRows,
  ...Object.values(TEXT),
];

export interface AnnotateConfig extends TextValues<typeof TEXT> {
  readonly enabled: boolean;
  readonly excerptLines: number;
  readonly editorMaxRows: number;
}

export function annotateConfig(get: <T>(definition: SettingDefinition<T>) => T): AnnotateConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(enabled),
    excerptLines: get(excerptLines),
    editorMaxRows: get(editorMaxRows),
  };
}
