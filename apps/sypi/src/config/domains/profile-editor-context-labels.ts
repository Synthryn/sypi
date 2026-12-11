import { labelSettings } from "./label-table.ts";

/** Labels the profile editor added after its first table filled. */
export const profileEditorContextLabels = labelSettings("profileEditor", "Profile editor", {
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
