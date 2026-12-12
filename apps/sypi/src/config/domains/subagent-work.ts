import { boolSetting, choiceSetting, intSetting, textSetting, sensitive } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Agents", group, label });

export const subagentsIsolation = boolSetting({
  id: "subagents.isolation",
  default: true,
  description:
    "Let an agent work in its own copy of the repository when its task asks for isolation. Off refuses such a task.",
  ui: ui("Pool", "Allow isolated agents"),
});
export const subagentsAutoApply = sensitive(
  boolSetting({
    id: "subagents.autoApply",
    default: false,
    description:
      "Merge an isolated agent's changes into your files, left uncommitted, as soon as it completes, without waiting for the apply request you would approve. A change that does not fit the current files stays in its copy.",
    ui: ui("Pool", "Apply isolated work automatically"),
  }),
);
export const subagentsMaxRuntime = intSetting({
  id: "subagents.maxRuntimeSeconds",
  default: 0,
  min: 0,
  max: 86_400,
  description: "Seconds an agent may run before it is stopped; 0 sets no limit.",
  ui: ui("Pool", "Longest agent run (s)"),
});
export const subagentsWorktreeBase = sensitive(
  textSetting({
    id: "subagents.worktreeBase",
    default: "",
    empty: true,
    description:
      "Absolute folder that holds isolated agents' repository copies. Empty uses SyPi's own state folder. At start, copies there that an earlier SyPi run left behind for this repository are removed if unchanged or offered to apply or discard; nothing else in the folder is touched.",
    ui: ui("Isolation", "Copies folder"),
    pattern: /^\/\P{Cc}{0,4095}$/u,
    expect: "an absolute folder path",
  }),
);
export const subagentsBranchPrefix = sensitive(
  textSetting({
    id: "subagents.branchPrefix",
    default: "sypi/child-",
    description:
      "Start of the branch name each isolated agent's copy gets; the first characters of its id follow. Letters, digits, . _ - and /, at most 40 characters.",
    ui: ui("Isolation", "Branch prefix"),
    pattern: /^(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/u,
    expect: "a branch name prefix of letters, digits, . _ - and /",
  }),
);
export const subagentsWorktreeOnExit = choiceSetting({
  id: "subagents.worktreeOnExit",
  default: "settled-removed",
  options: ["settled-removed", "keep-all"] as const,
  labels: { "settled-removed": "Remove when the run ends", "keep-all": "Keep all" },
  description:
    "Remove when the run ends: an isolated copy nobody applied is deleted when the run that started it ends. Keep all: it is kept; the next start offers one that holds changes to apply or discard and leaves unchanged ones in place.",
  ui: ui("Isolation", "Unapplied copies"),
});

export const SUBAGENT_WORK_SETTINGS = [
  subagentsIsolation,
  subagentsAutoApply,
  subagentsMaxRuntime,
  subagentsWorktreeBase,
  subagentsBranchPrefix,
  subagentsWorktreeOnExit,
] as const;
