import { boolSetting, choiceSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("skills", "Skills", "Skills", {
  title: ["Title", "Skills", "Heading of the skills list."],
  emptyLabel: ["Empty text", "No skills found.", "Shown when no skill exists."],
  enableLabel: ["Enable button", "Enable", "Label of the button that turns a skill on."],
  disableLabel: ["Disable button", "Disable", "Label of the button that turns a skill off."],
  viewLabel: ["View button", "View file", "Label of the button that shows a skill's file."],
  hideLabel: ["Hide button", "Hide file", "Label of the button that hides a skill's file."],
  closeLabel: ["Close button", "Close", "Label of the button that closes the panel."],
  enabledLabel: ["Enabled text", "enabled", "Status of a skill that is on."],
  disabledLabel: ["Disabled text", "disabled", "Status of a skill that is off."],
  globalLabel: ["Global text", "global", "Names a skill found in your home folder."],
  projectLabel: ["Project text", "project", "Names a skill found in the project."],
  sourceLabel: ["Source text", "{path}", "How a skill's file is written; {path} is its path."],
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

export const skillsWriteScope = choiceSetting({
  id: "skills.writeScope",
  default: "project",
  options: ["project", "global"] as const,
  description: "Where turning a skill on or off is saved: for this project or for every project.",
  ui: { tab: "Skills", group: "Skills", label: "Save choices for" },
});
export const skillsShowPath = boolSetting({
  id: "skills.showPath",
  default: true,
  description: "Show the path of each skill's file.",
  ui: { tab: "Skills", group: "Skills", label: "Show path" },
});
export const skillsPreviewLines = intSetting({
  id: "skills.previewLines",
  default: 20,
  min: 1,
  max: 500,
  description: "Lines of a skill's file shown when it is opened.",
  ui: { tab: "Skills", group: "Skills", label: "File lines" },
});

export const SKILLS_SETTINGS = [
  ...labels.list,
  skillsWriteScope,
  skillsShowPath,
  skillsPreviewLines,
] as const;

export type SkillsConfig = ReturnType<typeof labels.read> & {
  readonly writeScope: "project" | "global";
  readonly showPath: boolean;
  readonly previewLines: number;
};

export function skillsConfig(get: <T>(definition: SettingDefinition<T>) => T): SkillsConfig {
  return {
    ...labels.read(get),
    writeScope: get(skillsWriteScope),
    showPath: get(skillsShowPath),
    previewLines: get(skillsPreviewLines),
  };
}
