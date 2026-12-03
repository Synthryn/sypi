import { labelSettings } from "./label-table.ts";

/** Labels of the context rows the profile editor added after its first table filled. */
export const profileEditorContextLabels = labelSettings(
  "profileEditor",
  "Profiles",
  "Profile editor",
  {
    rowSoftChildBudget: [
      "Subagent wrap-up row",
      "Wrap-up after requests per subagent (0 = never)",
      "Label of how many model requests a subagent makes before it is told to report what is done and what is left.",
    ],
  },
);
