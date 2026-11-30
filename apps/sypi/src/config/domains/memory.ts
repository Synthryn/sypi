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
    ui: { tab: "Text", group: "Memory", label },
  });

export const memoryTitle = text("title", "Title", "Memory", "Heading of the Memory panel.");
export const memorySearchPlaceholder = text(
  "searchPlaceholder",
  "Search hint",
  "Search memories",
  "Hint in the Memory panel's search field.",
);
export const memoryEmptyLabel = text(
  "emptyLabel",
  "Empty text",
  "Nothing remembered yet.",
  "Shown when the runtime holds no memories.",
);
export const memoryNoMatchLabel = text(
  "noMatchLabel",
  "No-match text",
  "No memory matches.",
  "Shown when the search matches no memory.",
);
export const memoryLoadingLabel = text(
  "loadingLabel",
  "Loading text",
  "Loading memories...",
  "Shown while the memories are being read.",
);
export const memoryCountLabel = text(
  "countLabel",
  "Count text",
  "{shown} of {total}",
  "Count under the search field; {shown} match and {total} exist.",
);
export const memorySourceLabel = text(
  "sourceLabel",
  "Source text",
  "from {source}",
  "Provenance part naming what supplied the memory; {source} is its label.",
);
export const memoryWhenLabel = text(
  "whenLabel",
  "When text",
  "learned {when}",
  "Provenance part saying when the memory was learned; {when} is the time.",
);
export const memoryWhereLabel = text(
  "whereLabel",
  "Where text",
  "in {where}",
  "Provenance part saying where the memory was learned; {where} is the session or workspace.",
);
export const memorySeparator = text(
  "separator",
  "Provenance separator",
  " \u00b7 ",
  "Text between the parts of a memory's provenance line.",
);
export const memoryEditLabel = text(
  "editLabel",
  "Edit button",
  "Edit",
  "Label of the edit button.",
);
export const memoryForgetLabel = text(
  "forgetLabel",
  "Forget button",
  "Forget",
  "Label of the button that removes a memory.",
);
export const memoryConfirmLabel = text(
  "confirmLabel",
  "Confirm question",
  "Forget this for good?",
  "Question shown before a memory is forgotten.",
);
export const memoryConfirmYes = text(
  "confirmYes",
  "Confirm button",
  "Yes, forget",
  "Label of the button that confirms forgetting.",
);
export const memoryConfirmNo = text(
  "confirmNo",
  "Keep button",
  "Keep",
  "Label of the button that keeps the memory.",
);
export const memorySaveLabel = text(
  "saveLabel",
  "Save button",
  "Save",
  "Label of the save button.",
);
export const memoryCancelLabel = text(
  "cancelLabel",
  "Cancel button",
  "Cancel",
  "Label of the button that abandons an edit.",
);
export const memoryCloseLabel = text(
  "closeLabel",
  "Close button",
  "Close",
  "Label of the button that closes the panel.",
);
export const memoryPendingLabel = text(
  "pendingLabel",
  "Proposed summary heading",
  "Proposed summary",
  "Heading above a consolidated summary the reflection model proposed and that waits for you.",
);
export const memoryPendingSourcesLabel = text(
  "pendingSourcesLabel",
  "Proposed summary sources",
  "from {sources}",
  "Line naming the memories a proposed summary consolidates; {sources} lists their ids.",
);
export const memoryApproveLabel = text(
  "approveLabel",
  "Approve button",
  "Approve",
  "Label of the button that saves the proposed summary as a memory.",
);
export const memoryDiscardLabel = text(
  "discardLabel",
  "Discard button",
  "Discard",
  "Label of the button that drops the proposed summary without saving it.",
);
export const memoryConfirmForget = sensitive(
  boolSetting({
    id: "memory.confirmForget",
    default: true,
    description: "Ask before a memory is forgotten.",
    ui: { tab: "Behaviour", group: "Memory", label: "Confirm forgetting" },
  }),
);
export const memoryShowProvenance = boolSetting({
  id: "memory.showProvenance",
  default: true,
  description: "Show where and when each memory was learned.",
  ui: { tab: "Appearance", group: "Memory", label: "Show provenance" },
});
export const memoryPreviewLines = intSetting({
  id: "memory.previewLines",
  default: 3,
  min: 1,
  max: 50,
  description: "Lines of a memory's text shown in the list.",
  ui: { tab: "Appearance", group: "Memory", label: "Preview lines" },
});
export const memoryWhenFormat = choiceSetting({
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
