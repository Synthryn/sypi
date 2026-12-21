import { boolSetting } from "../registry.ts";

const UI = { tab: "Interface", group: "Session library" } as const;

export const libraryGroupByRepository = boolSetting({
  id: "library.groupByRepository",
  default: false,
  description:
    "Group the library's sessions under a header per git worktree, worktrees of one repository together. A session is placed by the folder it was recorded in; sessions with no recorded folder, such as imported ones, stand under their own header. Off lists them in one run.",
  ui: { ...UI, label: "Group sessions by worktree" },
});
