import { labelSettings } from "./label-table.ts";

export const profileEditorPruneLabels = labelSettings(
  "profileEditor",
  "Profiles",
  "Profile editor",
  {
    rowEnvironmentLine: [
      "Environment line row",
      "Tell the model the date and folder",
      "Label of whether the instructions carry a line with the date, working folder, platform and git branch.",
    ],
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
    rowSupersedeReads: [
      "Supersede reads row",
      "Replace stale file reads (off, on)",
      "Label of whether an older read of a file, read again whole later, is replaced by a short stand-in in each request; originals are kept.",
    ],
    rowDropUseless: [
      "Drop empty results row",
      "Drop results that found nothing (off, on)",
      "Label of whether consumed tool results that found nothing are replaced by a short stand-in in each request; originals are kept.",
    ],
    rowRuleWalkUp: [
      "Parent rule files row",
      "Rule files of parent folders (off, on)",
      "Label of whether the rule files in the folders above the workspace, up to the repository root, are read too.",
    ],
    rowRuleUserFile: [
      "Personal rule file row",
      "Personal rule file (in SyPi's home folder)",
      "Label of the name of the personal rule file read before the project's; empty reads none.",
    ],
  },
);
