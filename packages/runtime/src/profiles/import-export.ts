import { contextSettings, type ContextSettings } from "./context-settings.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { parseAppearanceSettingsPatch, type AppearanceColorRole } from "./appearance-settings.ts";
import { isSkillName, MAX_SKILL_SELECTIONS } from "../skills/discovery.ts";
import {
  PROFILE_SECTIONS,
  type ProfileDefinition,
  type ProfileSection,
  type SectionDefinition,
  type ResolvedProfile,
  type ResolvedSection,
} from "./resolve.ts";

export interface PortableAppearanceV1 {
  readonly theme: "light" | "dark";
  readonly colors?: Readonly<Partial<Record<AppearanceColorRole, string>>>;
  readonly contrast?: "normal" | "high";
  readonly spacing?: "compact" | "comfortable";
  readonly textDisplay?: "unicode" | "ascii";
}

export interface PortableCoreProfile {
  readonly format: "sypi-core-profile";
  readonly version: 1;
  readonly appearance: PortableAppearanceV1;
  readonly instructions: { readonly text: string };
  readonly skills: { readonly selectedSkillIds?: readonly string[] };
  readonly context?: ContextSettings;
}

export const PROFILE_TRANSFER_WARNINGS = [
  "missing-follow-source",
  "auth-bindings-unbound",
  "unsafe-instructions-omitted",
  "skills-unbound",
  "plugin-mcp-dependencies-unsupported",
  "permissions-and-authority-omitted",
] as const;
export type ProfileTransferWarning = (typeof PROFILE_TRANSFER_WARNINGS)[number];
export interface ProfileTransferPreview {
  readonly omittedPrivateFields: readonly "appearance.sidebar"[];
  readonly document: PortableCoreProfile;
  readonly warnings: readonly ProfileTransferWarning[];
}

const MAX_TEXT = 64 * 1024;
// Bounded recognition only; arbitrary prose cannot be certified free of unknown secrets or paths.
const PRIVATE_PATH = /(?:^|[\s"'(=])(?:\/[^\s]|~\/|[a-z]:[\\/]|\\\\)|file:\/\//iu;
const INVALID = "invalid portable core profile";

function object(value: unknown): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new TypeError(INVALID);
  return value as Record<string, unknown>;
}
function keys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    throw new TypeError(INVALID);
}
function hasSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret.length > 0 && value.includes(secret));
}
function assertStringsSafe(value: unknown, secrets: readonly string[]): void {
  if (typeof value === "string") {
    if (hasSecret(value, secrets)) throw new TypeError(INVALID);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (hasSecret(key, secrets)) throw new TypeError(INVALID);
      assertStringsSafe(child, secrets);
    }
  }
}

/** Internal versioned transfer DTO; deliberately separate from private persistence. */
export function parsePortableCoreProfile(
  value: unknown,
  knownSecrets: readonly string[] = [],
): PortableCoreProfile {
  const input = object(value);
  keys(input, ["format", "version", "appearance", "instructions", "skills"], ["context"]);
  if (input["format"] !== "sypi-core-profile" || input["version"] !== 1)
    throw new TypeError(INVALID);
  const appearance = object(input["appearance"]);
  keys(appearance, ["theme"], ["colors", "contrast", "spacing", "textDisplay"]);
  const theme = appearance["theme"];
  if (theme !== "light" && theme !== "dark") throw new TypeError(INVALID);
  const settings = Object.fromEntries(
    Object.entries(appearance).filter(([key]) => key !== "theme"),
  );
  const emptyColors =
    Object.hasOwn(settings, "colors") && Object.keys(object(settings["colors"])).length === 0;
  if (emptyColors) Reflect.deleteProperty(settings, "colors");
  const patch =
    Object.keys(settings).length === 0
      ? undefined
      : parseAppearanceSettingsPatch({ profileId: "transfer", updates: settings });
  if (Object.keys(settings).length > 0 && !patch?.updates) throw new TypeError(INVALID);
  const instructions = object(input["instructions"]);
  keys(instructions, ["text"]);
  const text = instructions["text"];
  if (
    typeof text !== "string" ||
    text.length > MAX_TEXT ||
    text.includes("\0") ||
    PRIVATE_PATH.test(text)
  )
    throw new TypeError(INVALID);
  const skills = object(input["skills"]);
  keys(skills, [], ["selectedSkillIds"]);
  let ids: string[] | undefined;
  if (Object.hasOwn(skills, "selectedSkillIds")) {
    const raw = skills["selectedSkillIds"];
    if (!Array.isArray(raw) || raw.length > MAX_SKILL_SELECTIONS) throw new TypeError(INVALID);
    ids = [];
    for (const id of raw) {
      if (typeof id !== "string" || id.length > 256 || !isSkillName(id) || ids.includes(id))
        throw new TypeError(INVALID);
      ids.push(id);
    }
  }
  const document: PortableCoreProfile = {
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme, ...patch?.updates, ...(emptyColors ? { colors: {} } : {}) },
    instructions: { text },
    skills: ids === undefined ? {} : { selectedSkillIds: ids },
    ...(input["context"] === undefined
      ? {}
      : { context: contextSettings(object(input["context"]) as ControlObject) }),
  };
  assertStringsSafe(document, knownSecrets);
  return document;
}

export function parseProfileTransferWarnings(value: unknown): readonly ProfileTransferWarning[] {
  if (!Array.isArray(value) || value.length > PROFILE_TRANSFER_WARNINGS.length)
    throw new TypeError(INVALID);
  const warnings: ProfileTransferWarning[] = [];
  for (const warning of value) {
    const match = PROFILE_TRANSFER_WARNINGS.find((candidate) => candidate === warning);
    if (!match || warnings.includes(match)) throw new TypeError(INVALID);
    warnings.push(match);
  }
  return warnings;
}

export function previewCoreProfileImport(
  value: unknown,
  knownSecrets: readonly string[] = [],
): ProfileTransferPreview {
  const document = parsePortableCoreProfile(value, knownSecrets);
  return {
    document,
    omittedPrivateFields: [],
    warnings: [
      "auth-bindings-unbound",
      "skills-unbound",
      "plugin-mcp-dependencies-unsupported",
      "permissions-and-authority-omitted",
    ],
  };
}

export function exportCoreProfile(
  profile: ResolvedProfile,
  knownSecrets: readonly string[] = [],
): ProfileTransferPreview {
  if (profile.draftError) throw new TypeError(INVALID);
  const rawText = profile.sections.instructions.values["text"];
  if (typeof rawText !== "string") throw new TypeError(INVALID);
  const unsafe = hasSecret(rawText, knownSecrets) || PRIVATE_PATH.test(rawText);
  const preview = previewCoreProfileImport(
    {
      format: "sypi-core-profile",
      version: 1,
      appearance: Object.fromEntries(
        Object.entries(profile.sections.appearance.values).filter(([key]) =>
          ["theme", "colors", "contrast", "spacing", "textDisplay"].includes(key),
        ),
      ),
      instructions: { text: unsafe ? "" : rawText },
      skills: profile.sections.skills.values,
      context: contextSettings(profile.sections.context.values),
    },
    knownSecrets,
  );
  return {
    ...preview,
    omittedPrivateFields: Object.hasOwn(profile.sections.appearance.values, "sidebar")
      ? ["appearance.sidebar"]
      : [],
    warnings: [
      ...preview.warnings,
      ...(unsafe ? ["unsafe-instructions-omitted" as const] : []),
      ...(profile.warnings.length > 0 ? ["missing-follow-source" as const] : []),
    ],
  };
}

export function importedCoreProfileSections(
  document: PortableCoreProfile,
): ProfileDefinition["sections"] {
  const checked = parsePortableCoreProfile(document);
  const appearance: Record<string, ControlValue> = { theme: checked.appearance.theme };
  if (checked.appearance.colors) {
    const colors: Record<string, string> = {};
    for (const [role, color] of Object.entries(checked.appearance.colors))
      if (color !== undefined) colors[role] = color;
    appearance["colors"] = colors;
  }
  for (const setting of ["contrast", "spacing", "textDisplay"] as const) {
    const value = checked.appearance[setting];
    if (value !== undefined) appearance[setting] = value;
  }
  const values: Record<ProfileSection, ControlObject> = {
    appearance,
    instructions: { text: checked.instructions.text },
    skills: { selectedSkillIds: [] },
    authReferences: {},
    permissionRequests: {},
    pluginConfiguration: {},
    context: { ...contextSettings(checked.context === undefined ? {} : { ...checked.context }) },
  };
  const sections: Partial<Record<ProfileSection, SectionDefinition>> = {};
  for (const section of PROFILE_SECTIONS) {
    const snapshot: ResolvedSection = { values: {}, provenance: {} };
    sections[section] = {
      source: { kind: "snapshot", section: snapshot },
      ...(["appearance", "instructions", "skills", "context"].includes(section)
        ? { local: values[section] }
        : {}),
    };
  }
  return sections;
}
