import {
  APPEARANCE_COLOR_ROLES,
  type AppearanceColorRole,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";

export type ProfileSettingSection =
  | "appearance"
  | "authReferences"
  | "pluginConfiguration"
  | "instructions"
  | "context"
  | "skills";

export interface ProfileSettingDefinition {
  readonly id: string;
  readonly label: string;
  readonly section: ProfileSettingSection;
  readonly color?: AppearanceColorRole;
  readonly capability?: "context" | "skills" | "sidebar";
}

/** Shared names and destinations only; effective values stay with the owned editor. */
export const PROFILE_SETTING_FIELDS = {
  name: { id: "name", label: "Profile name", section: "appearance" },
  appearance: [
    { id: "theme", label: "Dark appearance", section: "appearance" },
    { id: "contrast", label: "High contrast", section: "appearance" },
    { id: "spacing", label: "Compact spacing", section: "appearance" },
    { id: "textDisplay", label: "ASCII text", section: "appearance" },
  ],
  indicators: [
    { id: "contextUsage", label: "Context usage indicator", section: "appearance" },
    { id: "subscriptionUsage", label: "Subscription usage indicator", section: "appearance" },
  ],
  colors: APPEARANCE_COLOR_ROLES.map((color) => ({
    id: `color.${color}`,
    label: `Appearance color ${color}`,
    section: "appearance" as const,
    color,
  })),
  authReferences: [
    { id: "credentialReference", label: "Credential reference", section: "authReferences" },
    { id: "modelReference", label: "Model reference", section: "authReferences" },
  ],
  modelControls: [
    {
      id: "modelControls.effort",
      key: "effort",
      capabilityKey: "efforts",
      label: "Requested model effort",
      section: "authReferences",
    },
    {
      id: "modelControls.thinking",
      key: "thinking",
      capabilityKey: "thinking",
      label: "Requested model thinking",
      section: "authReferences",
    },
    {
      id: "modelControls.budget",
      key: "budget",
      capabilityKey: "budget",
      label: "Requested thinking budget",
      section: "authReferences",
    },
  ],
  instructions: {
    id: "instructions",
    label: "Profile instructions",
    section: "instructions",
  },
  context: [
    {
      id: "context.warningThreshold",
      key: "warningThreshold",
      label: "Context warning threshold",
      section: "context",
      capability: "context",
    },
    {
      id: "context.compaction",
      key: "compaction",
      label: "Context compaction policy",
      section: "context",
      capability: "context",
    },
    {
      id: "context.boundary",
      key: "boundary",
      label: "Context request boundary",
      section: "context",
      capability: "context",
    },
    {
      id: "context.method",
      key: "method",
      label: "Context compaction method",
      section: "context",
      capability: "context",
    },
  ],
  contextPrompt: {
    id: "context.summaryPrompt",
    label: "Context summary prompt",
    section: "context",
    capability: "context",
  },
  contextSource: {
    id: "context.source",
    label: "Context follow source ID",
    section: "context",
    capability: "context",
  },
  skills: {
    id: "skills.selectedSkillIds",
    label: "Profile selected Skill IDs",
    section: "skills",
    capability: "skills",
  },
  sidebar: [
    {
      id: "sidebar.visible",
      key: "visible",
      label: "Runtime context visibility",
      section: "appearance",
      capability: "sidebar",
    },
    {
      id: "sidebar.side",
      key: "side",
      label: "Runtime context side",
      section: "appearance",
      capability: "sidebar",
    },
    {
      id: "sidebar.expanded",
      key: "expanded",
      label: "Runtime context expansion",
      section: "appearance",
      capability: "sidebar",
    },
  ],
  sources: {
    appearance: {
      id: "appearance.source",
      label: "Appearance follow source ID",
      section: "appearance",
    },
    authReferences: {
      id: "authReferences.source",
      label: "Auth reference follow source ID",
      section: "authReferences",
    },
    pluginConfiguration: {
      id: "pluginConfiguration.source",
      label: "Plugin configuration follow source ID",
      section: "pluginConfiguration",
    },
    instructions: {
      id: "instructions.source",
      label: "Instructions follow source ID",
      section: "instructions",
    },
    skills: {
      id: "skills.source",
      label: "Skills follow source ID",
      section: "skills",
      capability: "skills",
    },
  },
} as const;

export const PROFILE_SETTING_DEFINITIONS: readonly ProfileSettingDefinition[] = [
  PROFILE_SETTING_FIELDS.name,
  ...PROFILE_SETTING_FIELDS.appearance,
  ...PROFILE_SETTING_FIELDS.indicators,
  ...PROFILE_SETTING_FIELDS.colors,
  ...PROFILE_SETTING_FIELDS.authReferences,
  ...PROFILE_SETTING_FIELDS.modelControls,
  PROFILE_SETTING_FIELDS.instructions,
  ...PROFILE_SETTING_FIELDS.context,
  PROFILE_SETTING_FIELDS.contextPrompt,
  PROFILE_SETTING_FIELDS.contextSource,
  PROFILE_SETTING_FIELDS.skills,
  ...PROFILE_SETTING_FIELDS.sidebar,
  ...Object.values(PROFILE_SETTING_FIELDS.sources),
];

const definitionsById: Readonly<Record<string, ProfileSettingDefinition>> = Object.fromEntries(
  PROFILE_SETTING_DEFINITIONS.map((field) => [field.id, field]),
);

export function profileSettingDefinition(id: string): ProfileSettingDefinition | undefined {
  return Object.hasOwn(definitionsById, id) ? definitionsById[id] : undefined;
}
