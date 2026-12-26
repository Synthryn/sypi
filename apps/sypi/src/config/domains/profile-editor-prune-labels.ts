import { labelSettings } from "./label-table.ts";

export const profileEditorPruneLabels = labelSettings("profileEditor", "Profile editor", {
  rowEnvironmentLine: [
    "Environment line row",
    "Tell the model the date and folder",
    "Label of whether the instructions carry a line with the date, working folder, platform and git branch.",
  ],
  rowSkillList: [
    "Skill list row",
    "Tell the model which skills exist",
    "Label of whether the instructions name the workspace skills, so the model can read one itself.",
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
  rowTimeNote: [
    "Time note row",
    "Note the time since the last message (off, on)",
    "Label of whether the first request after a long pause tells the model how long it has been since the previous message.",
  ],
  rowTimeNoteMinutes: [
    "Time note minutes row",
    "Pause that earns a time note (minutes)",
    "Label of the shortest pause, in minutes, after which the time note is added.",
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
});
