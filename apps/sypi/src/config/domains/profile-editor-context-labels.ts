import { labelSettings } from "./label-table.ts";

/** Labels the profile editor added after its first table filled. */
export const profileEditorContextLabels = labelSettings("profileEditor", "Profile editor", {
  rowMethodOrder: [
    "Method order row",
    "Compaction methods, in order",
    "Label of the comma-separated list of compaction methods tried in order; empty follows the method and its fallback.",
  ],
  rowAsyncCompaction: [
    "Async compaction row",
    "Prepare summary in background",
    "Label of whether a summary is prepared in the background as the context nears its threshold.",
  ],
  rowColdResumeMinutes: [
    "Cold resume minutes row",
    "Compact on cold resume after (minutes, 0 = never)",
    "Label of the minutes without a request after which the next request compacts first, because the prompt cache has expired.",
  ],
  rowColdResumeTokens: [
    "Cold resume tokens row",
    "Cold resume compacts at tokens",
    "Label of the estimated input size a cold resume must reach to compact.",
  ],
  rowShakeTarget: [
    "Shake target row",
    "Shake target (tokens)",
    "Label of the token count shake trims the request toward.",
  ],
  rowSoftChildBudget: [
    "Subagent wrap-up row",
    "Wrap-up after requests per subagent (0 = never)",
    "Label of how many model requests a subagent makes before it is told to report what is done and what is left.",
  ],
  scanPlaceholder: [
    "Find other tools hint",
    "folder to search, or Enter for the home and this project",
    "Hint in the field that names the folder Find other tools searches.",
  ],
});
