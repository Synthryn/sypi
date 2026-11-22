import { textSetting, type SettingDefinition } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

export const profilesActive = textSetting({
  id: "profiles.active",
  default: "",
  empty: true,
  pattern: /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/u,
  expect: "a profile name (letters, digits, - and _)",
  scopes: ["global", "live"],
  description:
    "The profile whose settings layer is active; empty uses none. Switching applies live and never touches a run already in flight.",
  ui: ui("Profiles", "Active profile"),
});

const text = (key: string, value: string, name: string, description: string) =>
  textSetting({
    id: `profiles.${key}`,
    default: value,
    empty: true,
    description,
    ui: ui("Profiles page", name),
  });

export const profilesTitle = text("title", "Profiles", "Title", "Heading of the Profiles page.");
export const profilesNone = text(
  "none",
  "default",
  "Name of no profile",
  "How the entry without a profile is listed.",
);
export const profilesActiveMark = text(
  "activeMark",
  "active",
  "Active marker",
  "Marks the profile in use.",
);
export const profilesChainSeparator = text(
  "chainSeparator",
  " \u2192 ",
  "Inheritance separator",
  "Joins a profile and the profiles it inherits from, child first.",
);
export const profilesFollow = text(
  "follow",
  "follow",
  "Follow label",
  "A setting that tracks its parent live.",
);
export const profilesFreeze = text(
  "freeze",
  "freeze",
  "Freeze label",
  "A setting that keeps a copy of the parent's value and reports a conflict when the parent moves.",
);
export const profilesDetach = text(
  "detach",
  "detach",
  "Detach label",
  "A setting that is the profile's own and ignores the parent.",
);
export const profilesConflict = text(
  "conflict",
  "conflict: parent is now {parent}, frozen at {frozen}",
  "Conflict text",
  "Shown on a frozen setting whose parent changed; {parent} and {frozen} are the two values.",
);
export const profilesKeepLabel = text(
  "keepLabel",
  "keep mine",
  "Keep button",
  "Keeps the frozen value and accepts the parent's new one as the baseline.",
);
export const profilesTakeLabel = text(
  "takeLabel",
  "take parent's",
  "Take parent's button",
  "Drops the frozen value so the setting follows the parent.",
);
export const profilesNoRows = text(
  "noRows",
  "Nothing is set in this profile or the ones it inherits from.",
  "Empty text",
  "Shown when the selected profile holds no values.",
);
export const profilesNewLabel = text(
  "newLabel",
  "New profile",
  "New button",
  "Starts creating a profile.",
);
export const profilesNamePlaceholder = text(
  "namePlaceholder",
  "name of the new profile",
  "Name hint",
  "Hint in the field that names a new profile.",
);
export const profilesInheritsLabel = text(
  "inheritsLabel",
  "inherits from {parent}",
  "Parent text",
  "Says which profile the new profile will inherit from; {parent} is its name.",
);
export const profilesSwitchLabel = text(
  "switchLabel",
  "Switch to it",
  "Switch button",
  "Makes the selected profile active.",
);
export const profilesCloseLabel = text(
  "closeLabel",
  "Close",
  "Close button",
  "Leaves the Profiles page.",
);
export const profilesSwitched = text(
  "switched",
  "Switched to {name}",
  "Switched notice",
  "Shown after switching; {name} is the profile.",
);
export const profilesCreated = text(
  "created",
  "Created {name}",
  "Created notice",
  "Shown after creating; {name} is the profile.",
);
export const profilesHints = text(
  "hints",
  "\u2191\u2193 profile  Tab settings  v runtime profiles  f follow  z freeze  d detach  n new  Enter switch  Esc close",
  "Key hints",
  "Hint line at the bottom of the Profiles page.",
);

export const PROFILES_SETTINGS = [
  profilesActive,
  profilesTitle,
  profilesNone,
  profilesActiveMark,
  profilesChainSeparator,
  profilesFollow,
  profilesFreeze,
  profilesDetach,
  profilesConflict,
  profilesKeepLabel,
  profilesTakeLabel,
  profilesNoRows,
  profilesNewLabel,
  profilesNamePlaceholder,
  profilesInheritsLabel,
  profilesSwitchLabel,
  profilesCloseLabel,
  profilesSwitched,
  profilesCreated,
  profilesHints,
] as const;

export interface ProfilesConfig {
  readonly active: string;
  readonly title: string;
  readonly none: string;
  readonly activeMark: string;
  readonly chainSeparator: string;
  readonly follow: string;
  readonly freeze: string;
  readonly detach: string;
  readonly conflict: string;
  readonly keepLabel: string;
  readonly takeLabel: string;
  readonly noRows: string;
  readonly newLabel: string;
  readonly namePlaceholder: string;
  readonly inheritsLabel: string;
  readonly switchLabel: string;
  readonly closeLabel: string;
  readonly switched: string;
  readonly created: string;
  readonly hints: string;
}

export function profilesConfig(get: <T>(definition: SettingDefinition<T>) => T): ProfilesConfig {
  return {
    active: get(profilesActive),
    title: get(profilesTitle),
    none: get(profilesNone),
    activeMark: get(profilesActiveMark),
    chainSeparator: get(profilesChainSeparator),
    follow: get(profilesFollow),
    freeze: get(profilesFreeze),
    detach: get(profilesDetach),
    conflict: get(profilesConflict),
    keepLabel: get(profilesKeepLabel),
    takeLabel: get(profilesTakeLabel),
    noRows: get(profilesNoRows),
    newLabel: get(profilesNewLabel),
    namePlaceholder: get(profilesNamePlaceholder),
    inheritsLabel: get(profilesInheritsLabel),
    switchLabel: get(profilesSwitchLabel),
    closeLabel: get(profilesCloseLabel),
    switched: get(profilesSwitched),
    created: get(profilesCreated),
    hints: get(profilesHints),
  };
}
