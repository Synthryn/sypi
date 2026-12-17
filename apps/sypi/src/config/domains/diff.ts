import { choiceSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (tab: string, label: string) => ({ tab, group: "Large diffs", label });

const diffModalLines = intSetting({
  id: "diff.modalLines",
  default: 40,
  min: 0,
  max: 100_000,
  description:
    "An edit card whose diff has more lines than this shows a summary and an 'open diff' button instead; 0 always draws the diff in the card.",
  ui: ui("Appearance", "Open in full screen above (lines)"),
});
const diffLongLines = choiceSetting({
  id: "diff.longLines",
  default: "ellipsis",
  options: ["ellipsis", "wrap"] as const,
  description:
    "A diff line wider than its view ends in an ellipsis, or wraps onto the rows below it.",
  ui: { tab: "Appearance", group: "Large diffs", label: "Long diff lines" },
});
const diffSummary = textSetting({
  id: "diff.summary",
  default: "{added} added, {removed} removed",
  description: "Summary of a large diff; {added} and {removed} are line counts.",
  ui: ui("Labels", "Summary"),
});
const diffOpenLabel = textSetting({
  id: "diff.openLabel",
  default: "open diff",
  description: "Button that opens a large diff in full screen.",
  ui: ui("Labels", "Open button"),
});
const diffModalTitle = textSetting({
  id: "diff.modalTitle",
  default: "Diff",
  description: "Title of the full-screen diff.",
  ui: ui("Labels", "Full-screen title"),
});
const diffCloseLabel = textSetting({
  id: "diff.closeLabel",
  default: "close (Esc)",
  description: "Button that closes the full-screen diff.",
  ui: ui("Labels", "Close button"),
});
const diffUnifiedLabel = textSetting({
  id: "diff.unifiedLabel",
  default: "unified",
  description: "Button that draws the full-screen diff in one column.",
  ui: ui("Labels", "Unified button"),
});
const diffSplitLabel = textSetting({
  id: "diff.splitLabel",
  default: "split",
  description: "Button that draws the full-screen diff side by side.",
  ui: ui("Labels", "Split button"),
});

const diffCopyLabel = textSetting({
  id: "diff.copyLabel",
  default: "copy diff",
  description:
    "Button under an edit's diff that copies the whole patch to the clipboard; empty leaves the button out.",
  empty: true,
  ui: ui("Labels", "Copy button"),
});

export const DIFF_SETTINGS = [
  diffModalLines,
  diffLongLines,
  diffSummary,
  diffOpenLabel,
  diffModalTitle,
  diffCloseLabel,
  diffUnifiedLabel,
  diffSplitLabel,
  diffCopyLabel,
] as const;

export interface DiffConfig {
  readonly modalLines: number;
  readonly longLines: "ellipsis" | "wrap";
  readonly summary: string;
  readonly openLabel: string;
  readonly modalTitle: string;
  readonly closeLabel: string;
  readonly unifiedLabel: string;
  readonly splitLabel: string;
  readonly copyLabel: string;
}

export function diffConfig(get: <T>(definition: SettingDefinition<T>) => T): DiffConfig {
  return {
    modalLines: get(diffModalLines),
    longLines: get(diffLongLines),
    summary: get(diffSummary),
    openLabel: get(diffOpenLabel),
    modalTitle: get(diffModalTitle),
    closeLabel: get(diffCloseLabel),
    unifiedLabel: get(diffUnifiedLabel),
    splitLabel: get(diffSplitLabel),
    copyLabel: get(diffCopyLabel),
  };
}
