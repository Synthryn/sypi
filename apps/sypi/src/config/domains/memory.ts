import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";

const text = (key: string, label: string, fallback: string, description: string) =>
  textSetting({
    id: `memory.${key}`,
    default: fallback,
    description,
    ui: { tab: "Labels", group: "Memory", label },
  });

const memoryTitle = text("title", "Title", "Memory", "Heading of the Memory panel.");
const memorySearchPlaceholder = text(
  "searchPlaceholder",
  "Search hint",
  "Search memories",
  "Hint in the Memory panel's search field.",
);
const memoryEmptyLabel = text(
  "emptyLabel",
  "Empty text",
  "Nothing remembered yet.",
  "Shown when the runtime holds no memories.",
);
const memoryMissingTitle = text(
  "missingTitle",
  "No memory plugin title",
  "No memory plugin installed",
  "Heading shown in the Memory panel when no installed plugin fills the memory role.",
);
const memoryMissingHint = text(
  "missingHint",
  "No memory plugin hint",
  "Install a memory plugin from Plugins (/plugins) and what the agent remembers will show up here.",
  "Line under the heading when no installed plugin fills the memory role.",
);
const memoryNoMatchLabel = text(
  "noMatchLabel",
  "No-match text",
  "No memory matches.",
  "Shown when the search matches no memory.",
);
const memoryLoadingLabel = text(
  "loadingLabel",
  "Loading text",
  "Loading memories...",
  "Shown while the memories are being read.",
);
const memoryCountLabel = text(
  "countLabel",
  "Count text",
  "{shown} of {total}",
  "Count under the search field; {shown} match and {total} exist.",
);
const memorySourceLabel = text(
  "sourceLabel",
  "Source text",
  "from {source}",
  "Provenance part naming what supplied the memory; {source} is its label.",
);
const memoryWhenLabel = text(
  "whenLabel",
  "When text",
  "learned {when}",
  "Provenance part saying when the memory was learned; {when} is the time.",
);
const memoryWhereLabel = text(
  "whereLabel",
  "Where text",
  "in {where}",
  "Provenance part saying where the memory was learned; {where} is the session or workspace.",
);
const memorySeparator = text(
  "separator",
  "Provenance separator",
  " \u00b7 ",
  "Text between the parts of a memory's provenance line.",
);
const memoryEditLabel = text("editLabel", "Edit button", "Edit", "Label of the edit button.");
const memoryForgetLabel = text(
  "forgetLabel",
  "Forget button",
  "Forget",
  "Label of the button that removes a memory.",
);
const memoryConfirmLabel = text(
  "confirmLabel",
  "Confirm question",
  "Forget this for good?",
  "Question shown before a memory is forgotten.",
);
const memoryConfirmYes = text(
  "confirmYes",
  "Confirm button",
  "Yes, forget",
  "Label of the button that confirms forgetting.",
);
const memoryConfirmNo = text(
  "confirmNo",
  "Keep button",
  "Keep",
  "Label of the button that keeps the memory.",
);
const memorySaveLabel = text("saveLabel", "Save button", "Save", "Label of the save button.");
const memoryCancelLabel = text(
  "cancelLabel",
  "Cancel button",
  "Cancel",
  "Label of the button that abandons an edit.",
);
const memoryCloseLabel = text(
  "closeLabel",
  "Close button",
  "Close",
  "Label of the button that closes the panel.",
);
const memoryPendingLabel = text(
  "pendingLabel",
  "Proposed summary heading",
  "Proposed summary",
  "Heading above a consolidated summary the reflection model proposed and that waits for you.",
);
const memoryPendingSourcesLabel = text(
  "pendingSourcesLabel",
  "Proposed summary sources",
  "from {sources}",
  "Line naming the memories a proposed summary consolidates; {sources} lists their ids.",
);
const memoryApproveLabel = text(
  "approveLabel",
  "Approve button",
  "Approve",
  "Label of the button that saves the proposed summary as a memory.",
);
const memoryDiscardLabel = text(
  "discardLabel",
  "Discard button",
  "Discard",
  "Label of the button that drops the proposed summary without saving it.",
);
const memoryConfirmForget = sensitive(
  boolSetting({
    id: "memory.confirmForget",
    default: true,
    description: "Ask before a memory is forgotten.",
    ui: { tab: "Behaviour", group: "Memory", label: "Confirm forgetting" },
  }),
);
const memoryShowProvenance = boolSetting({
  id: "memory.showProvenance",
  default: true,
  description: "Show where and when each memory was learned.",
  ui: { tab: "Appearance", group: "Memory", label: "Show provenance" },
});
const memoryPreviewLines = intSetting({
  id: "memory.previewLines",
  default: 3,
  min: 1,
  max: 50,
  description: "Lines of a memory's text shown in the list.",
  ui: { tab: "Appearance", group: "Memory", label: "Preview lines" },
});
const memoryWhenFormat = choiceSetting({
  id: "memory.whenFormat",
  default: "relative",
  options: ["relative", "absolute"] as const,
  description: "Show when a memory was learned as 'two hours ago' or as a date and time.",
  ui: { tab: "Appearance", group: "Memory", label: "Time format" },
});

export const MEMORY_SETTINGS = [
  memoryTitle,
  memorySearchPlaceholder,
  memoryEmptyLabel,
  memoryMissingTitle,
  memoryMissingHint,
  memoryNoMatchLabel,
  memoryLoadingLabel,
  memoryCountLabel,
  memorySourceLabel,
  memoryWhenLabel,
  memoryWhereLabel,
  memorySeparator,
  memoryEditLabel,
  memoryForgetLabel,
  memoryConfirmLabel,
  memoryConfirmYes,
  memoryConfirmNo,
  memorySaveLabel,
  memoryCancelLabel,
  memoryCloseLabel,
  memoryPendingLabel,
  memoryPendingSourcesLabel,
  memoryApproveLabel,
  memoryDiscardLabel,
  memoryConfirmForget,
  memoryShowProvenance,
  memoryPreviewLines,
  memoryWhenFormat,
] as const;

export interface MemoryConfig {
  readonly title: string;
  readonly searchPlaceholder: string;
  readonly emptyLabel: string;
  readonly missingTitle: string;
  readonly missingHint: string;
  readonly noMatchLabel: string;
  readonly loadingLabel: string;
  readonly countLabel: string;
  readonly sourceLabel: string;
  readonly whenLabel: string;
  readonly whereLabel: string;
  readonly separator: string;
  readonly editLabel: string;
  readonly forgetLabel: string;
  readonly confirmLabel: string;
  readonly confirmYes: string;
  readonly confirmNo: string;
  readonly saveLabel: string;
  readonly cancelLabel: string;
  readonly closeLabel: string;
  readonly pendingLabel: string;
  readonly pendingSourcesLabel: string;
  readonly approveLabel: string;
  readonly discardLabel: string;
  readonly confirmForget: boolean;
  readonly showProvenance: boolean;
  readonly previewLines: number;
  readonly whenFormat: "relative" | "absolute";
}

export function memoryConfig(get: <T>(definition: SettingDefinition<T>) => T): MemoryConfig {
  return {
    title: get(memoryTitle),
    searchPlaceholder: get(memorySearchPlaceholder),
    emptyLabel: get(memoryEmptyLabel),
    missingTitle: get(memoryMissingTitle),
    missingHint: get(memoryMissingHint),
    noMatchLabel: get(memoryNoMatchLabel),
    loadingLabel: get(memoryLoadingLabel),
    countLabel: get(memoryCountLabel),
    sourceLabel: get(memorySourceLabel),
    whenLabel: get(memoryWhenLabel),
    whereLabel: get(memoryWhereLabel),
    separator: get(memorySeparator),
    editLabel: get(memoryEditLabel),
    forgetLabel: get(memoryForgetLabel),
    confirmLabel: get(memoryConfirmLabel),
    confirmYes: get(memoryConfirmYes),
    confirmNo: get(memoryConfirmNo),
    saveLabel: get(memorySaveLabel),
    cancelLabel: get(memoryCancelLabel),
    closeLabel: get(memoryCloseLabel),
    pendingLabel: get(memoryPendingLabel),
    pendingSourcesLabel: get(memoryPendingSourcesLabel),
    approveLabel: get(memoryApproveLabel),
    discardLabel: get(memoryDiscardLabel),
    confirmForget: get(memoryConfirmForget),
    showProvenance: get(memoryShowProvenance),
    previewLines: get(memoryPreviewLines),
    whenFormat: get(memoryWhenFormat),
  };
}
