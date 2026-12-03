import { labelSettings } from "./label-table.ts";

export const profileEditorPruneLabels = labelSettings(
  "profileEditor",
  "Profiles",
  "Profile editor",
  {
    rowAutoPrune: [
      "Auto-prune row",
      "Drop old tool results (off, on)",
      "Label of whether each request leaves out tool results from before the current turn beyond the newest few; the stored conversation and originals are kept.",
    ],
    rowAutoPruneKeep: [
      "Auto-prune keep row",
      "Tool results kept whole (auto-prune)",
      "Label of how many of the newest tool results auto-prune keeps in each request.",
    ],
  },
);
