import { homedir } from "node:os";
import { join } from "node:path";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  type ReadSetting,
  commaList,
} from "../registry.ts";
import { importedSkillsDirectory } from "../home.ts";
import { composerSkillRoots } from "./composer.ts";
import { labelSettings } from "./label-table.ts";
import { chosenFolders, switchSetting } from "./switches.ts";

const labels = labelSettings("skills", "Skills", {
  title: ["Title", "Skills", "Heading of the skills list."],
  emptyLabel: ["Empty text", "No skills found.", "Title of the card shown when no skill exists."],
  emptyHint: [
    "Empty hint",
    "A skill is a folder with a SKILL.md. Put one under .agents/skills in the project, or in a folder listed in the composer's skill roots.",
    "One line under the empty title.",
  ],
  enableLabel: ["Enable button", "Enable", "Label of the button that turns a skill on."],
  disableLabel: ["Disable button", "Disable", "Label of the button that turns a skill off."],
  viewLabel: ["View button", "View file", "Label of the button that shows a skill's file."],
  hideLabel: ["Hide button", "Hide file", "Label of the button that hides a skill's file."],
  editLabel: [
    "Edit button",
    "Edit",
    "Label of the button that opens a skill's file in your editor.",
  ],
  deleteLabel: ["Delete button", "Delete", "Label of the button that deletes a skill's folder."],
  confirmDeleteLabel: [
    "Delete question",
    "Delete the folder of {name}?",
    "Asked before a skill's folder is deleted; {name} is the skill.",
  ],
  confirmLabel: ["Confirm button", "Delete folder", "Label of the button that confirms a delete."],
  cancelLabel: ["Cancel button", "Cancel", "Label of the button that keeps the skill."],
  tokensLabel: [
    "Tokens text",
    "~{count} tokens",
    "Estimated cost of a skill's entry in the skill list; {count} is the number of tokens.",
  ],
  usesLabel: [
    "Uses text",
    "used {count}×",
    "How often a skill was invoked in this profile; {count} is the number of times.",
  ],
  enabledLabel: ["Enabled text", "enabled", "Status of a skill that is on."],
  disabledLabel: ["Disabled text", "disabled", "Status of a skill that is off."],
  globalLabel: ["Global text", "global", "Names a skill found in your home folder."],
  projectLabel: ["Project text", "project", "Names a skill found in the project."],
  sourceLabel: ["Source text", "{path}", "How a skill's file is written; {path} is its path."],
  refusedLabel: [
    "Not loaded text",
    "Not loaded: {reason}",
    "Shown for a skill that is left out of a session; {reason} says why.",
  ],
  noDescription: [
    "No description text",
    "No description.",
    "Shown for a skill that describes nothing.",
  ],
  unreadable: [
    "Unreadable text",
    "The file cannot be read.",
    "Shown when a skill's file cannot be read.",
  ],
});

const skillsWriteScope = choiceSetting({
  id: "skills.writeScope",
  default: "project",
  options: ["project", "global"] as const,
  description: "Where turning a skill on or off is saved: for this project or for every project.",
  ui: { tab: "Skills", group: "Skills", label: "Save choices for" },
});
const skillsShowPath = boolSetting({
  id: "skills.showPath",
  default: true,
  description: "Show the path of each skill's file.",
  ui: { tab: "Skills", group: "Skills", label: "Show path" },
});
const skillsPreviewLines = intSetting({
  id: "skills.previewLines",
  default: 20,
  min: 1,
  max: 500,
  description: "Lines of a skill's file shown when it is opened.",
  ui: { tab: "Skills", group: "Skills", label: "File lines" },
});

/** Skill folders other setups keep: workspace-relative, or under the home folder when they start with `~/`. */
const SOURCE_FOLDERS = [
  ".claude/skills",
  ".codex/skills",
  ".opencode/skills",
  "~/.claude/skills",
  "~/.agents/skills",
] as const;
const skillsSources = switchSetting({
  id: "skills.sources",
  folders: SOURCE_FOLDERS,
  on: false,
  description:
    "Extra skill folders the composer's $ list reads, switched on or off each: .claude/skills, .codex/skills, .opencode/skills (this workspace), ~/.claude/skills and ~/.agents/skills (your home folder). Chosen folders come after composer.skillRoots; skills you imported, kept in SyPi's own home, come last. The model is told about the skills in the chosen folders of this workspace too.",
  ui: { tab: "Skills", group: "Skills", label: "Skill sources" },
});

/** The ticked sources inside the workspace; the runtime lists their skills to the model. */
export function workspaceSkillFolders(get: ReadSetting): readonly string[] {
  return chosenFolders(get(skillsSources), SOURCE_FOLDERS).filter(
    (folder) => !folder.startsWith("~/"),
  );
}

/** `composer.skillRoots` followed by the chosen skill sources, `~/` made absolute, each root once. */
export function allSkillRoots(get: ReadSetting): string {
  const chosen = chosenFolders(get(skillsSources), SOURCE_FOLDERS).map((folder) =>
    folder.startsWith("~/") ? join(homedir(), folder.slice(2)) : folder,
  );
  return [
    ...new Set([...commaList(get(composerSkillRoots)), ...chosen, importedSkillsDirectory()]),
  ].join(",");
}

export const SKILLS_SETTINGS = [
  ...labels.list,
  skillsWriteScope,
  skillsShowPath,
  skillsPreviewLines,
  skillsSources,
] as const;

export type SkillsConfig = ReturnType<typeof labels.read> & {
  readonly writeScope: "project" | "global";
  readonly showPath: boolean;
  readonly previewLines: number;
};

export function skillsConfig(get: ReadSetting): SkillsConfig {
  return {
    ...labels.read(get),
    writeScope: get(skillsWriteScope),
    showPath: get(skillsShowPath),
    previewLines: get(skillsPreviewLines),
  };
}
