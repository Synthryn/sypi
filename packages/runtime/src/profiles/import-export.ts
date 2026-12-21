import {
  contextSettings,
  DEFAULT_CONTEXT_SETTINGS,
  type ContextSettings,
} from "./context-settings.ts";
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

interface PortableAppearanceV1 {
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
// A real filesystem path: home, drive letter, UNC, file URL, or an absolute path of two or more
// segments. A lone "/help" is a command, not a path; "@/path" is an include and counts.
const PRIVATE_PATH =
  /(?:^|[\s"'(=@<[`])(?:~\/\S*|[a-z]:[\\/]\S*|\\\\\S+|\/[^\s/]+\/[^\s/]\S*)|file:\/\/\S*/imu;
const SHOWN_PATH = 48;

/** The first private path in `text` and its 1-based line, or undefined when there is none. */
export function privatePath(
  text: string,
): { readonly line: number; readonly path: string } | undefined {
  const found = PRIVATE_PATH.exec(text);
  if (found === null) return undefined;
  const path = found[0].replace(/^[\s"'(=@<[`]/u, "");
  const at = found.index + found[0].length - path.length;
  return {
    line: text.slice(0, at).split("\n").length,
    path: path.length > SHOWN_PATH ? `${path.slice(0, SHOWN_PATH - 1)}…` : path,
  };
}

/** Why instruction text cannot be copied into a profile, naming the one rule it breaks. */
export function unsafeInstructions(text: string): string | undefined {
  if (text.length > MAX_TEXT) return "is larger than 64 KiB; import a shorter copy.";
  if (text.includes("\0")) return "contains a NUL character; remove it from a separate copy.";
  const path = privatePath(text);
  return path && `has a private path on line ${path.line}: ${path.path}`;
}
const INVALID = "invalid portable core profile";

function object(value: unknown, field = "profile"): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new TypeError(`${INVALID}: ${field}: use a JSON object.`);
  return value as Record<string, unknown>;
}
function keys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
  field = "profile",
): void {
  for (const key of required)
    if (!Object.hasOwn(value, key))
      throw new TypeError(`${INVALID}: ${field}.${key}: add this required field.`);
  for (const key of Object.keys(value))
    if (!required.includes(key) && !optional.includes(key))
      throw new TypeError(
        `${INVALID}: ${field}.${key}: remove this unsupported field from a separate copy.`,
      );
}
function hasSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret.length > 0 && value.includes(secret));
}
function assertStringsSafe(value: unknown, secrets: readonly string[], field = "profile"): void {
  if (typeof value === "string") {
    if (hasSecret(value, secrets))
      throw new TypeError(
        `${INVALID}: ${field}: remove the credential value from a separate copy.`,
      );
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (hasSecret(key, secrets))
        throw new TypeError(
          `${INVALID}: ${field}: remove credential-bearing field names from a separate copy.`,
        );
      assertStringsSafe(child, secrets, `${field}.${key}`);
    }
  }
}

/** Internal versioned transfer DTO; deliberately separate from private persistence. */
export function parsePortableCoreProfile(
  inputValue: unknown,
  knownSecrets: readonly string[] = [],
): PortableCoreProfile {
  const input = object(inputValue);
  keys(input, ["format", "version", "appearance", "instructions", "skills"], ["context"]);
  if (input["format"] !== "sypi-core-profile")
    throw new TypeError(`${INVALID}: format: use sypi-core-profile.`);
  if (input["version"] !== 1) throw new TypeError(`${INVALID}: version: export version 1.`);
  const appearance = object(input["appearance"], "appearance");
  keys(appearance, ["theme"], ["colors", "contrast", "spacing", "textDisplay"], "appearance");
  const theme = appearance["theme"];
  if (theme !== "light" && theme !== "dark")
    throw new TypeError(`${INVALID}: appearance.theme: choose light or dark.`);
  const settings = Object.fromEntries(
    Object.entries(appearance).filter(([key]) => key !== "theme"),
  );
  const emptyColors =
    Object.hasOwn(settings, "colors") &&
    Object.keys(object(settings["colors"], "appearance.colors")).length === 0;
  if (emptyColors) Reflect.deleteProperty(settings, "colors");
  const appearanceFixes: Record<string, string> = {
    colors: "use supported color roles and hexadecimal color strings",
    contrast: "choose normal or high",
    spacing: "choose compact or comfortable",
    textDisplay: "choose unicode or ascii",
  };
  for (const [field, value] of Object.entries(settings))
    if (!parseAppearanceSettingsPatch({ profileId: "transfer", updates: { [field]: value } }))
      throw new TypeError(`${INVALID}: appearance.${field}: ${appearanceFixes[field]}.`);
  const patch =
    Object.keys(settings).length === 0
      ? undefined
      : parseAppearanceSettingsPatch({ profileId: "transfer", updates: settings });
  if (Object.keys(settings).length > 0 && !patch?.updates)
    throw new TypeError(
      `${INVALID}: appearance.colors/contrast/spacing/textDisplay: use valid color strings, normal/high contrast, compact/comfortable spacing and unicode/ascii text.`,
    );
  const instructions = object(input["instructions"], "instructions");
  keys(instructions, ["text"], [], "instructions");
  const text = instructions["text"];
  if (typeof text !== "string") throw new TypeError(`${INVALID}: instructions.text: use text.`);
  const unsafe = unsafeInstructions(text);
  if (unsafe !== undefined) throw new TypeError(`${INVALID}: instructions.text: ${unsafe}`);
  const skills = object(input["skills"], "skills");
  keys(skills, [], ["selectedSkillIds"], "skills");
  let ids: string[] | undefined;
  if (Object.hasOwn(skills, "selectedSkillIds")) {
    const raw = skills["selectedSkillIds"];
    if (!Array.isArray(raw) || raw.length > MAX_SKILL_SELECTIONS)
      throw new TypeError(
        `${INVALID}: skills.selectedSkillIds: use an array of at most ${MAX_SKILL_SELECTIONS} unique skill names.`,
      );
    ids = [];
    for (const id of raw) {
      if (typeof id !== "string" || id.length > 256 || !isSkillName(id) || ids.includes(id))
        throw new TypeError(
          `${INVALID}: skills.selectedSkillIds: remove duplicates and use valid hyphen-separated skill names.`,
        );
      ids.push(id);
    }
  }
  let context: ContextSettings | undefined;
  if (input["context"] !== undefined) {
    const raw = object(input["context"], "context");
    const fixes: Record<string, string> = {
      compaction: "choose ask or auto",
      warningThreshold: "use a number greater than 0 and at most 100",
      boundary: "choose next-request or next-run",
      method: "choose summary, truncate, snapcompact or shake",
      methodOrder:
        "list summary, truncate, snapcompact and shake separated by commas, or leave it empty",
      async: "choose off or on",
      coldResumeMinutes: "use a whole number of minutes from 0 (never) to 1440",
      coldResumeTokens: "use a whole number from 0 to 10000000",
      shakeTargetTokens: "use a whole number from 0 to 10000000",
      summaryPrompt: "use nonempty text of at most 16 KiB",
      maxModelRequestsPerTurn: "use a whole number from 0 (unbounded) to 10000",
      maxModelRequestsPerChild: "use a whole number from 0 (unbounded) to 10000",
      softRequestsPerChild: "use a whole number from 0 (never) to 10000",
      maxContinuationsPerTurn: "use a whole number from 0 (never) to 32",
      ruleFiles: "list known rule file names separated by commas",
      imageInput: "choose inline, provider-files or withhold",
      thresholdTokens: "use a whole number from 0 (use the percentage) to 10000000",
      keepRecentTokens: "use a whole number from 0 to 2000000",
      reserveTokens: "use a whole number from 0 to 1000000",
      methodFallback: "choose none or truncate",
      nativeCompaction: "choose off or on",
      modelThresholds: "use a JSON object of model names and percentages above 0 and at most 100",
      snapFrames: "use a whole number from 1 to 8",
      snapFrameSize: "use a whole number from 256 to 2048",
      summaryMaxBytes: "use a whole number from 1024 to 262144",
      maxRequestBytes: "use a whole number from 0 (no limit) to 100000000",
      extraRuleFiles:
        "list at most 8 workspace-relative .md, .mdc or .txt files separated by commas",
      ruleFileMaxBytes: "use a whole number from 1024 to 262144",
      ruleWalkUp: "choose off or on",
      ruleUserFile:
        "use one .md, .mdc or .txt file name inside SyPi's home folder, or leave it empty",
      includeModel: "choose off or on",
      environmentLine: "choose off or on",
      workspaceTree: "choose off, shallow or full",
      autoPrune: "choose off or on",
      autoPruneKeepLast: "use a whole number from 1 to 10000",
      supersedeReads: "choose off or on",
      dropUseless: "choose off or on",
      timeNote: "choose off or on",
      timeNoteMinutes: "use a whole number of minutes from 1 to 525600",
    };
    for (const [field, value] of Object.entries(raw)) {
      try {
        // Roles name this machine's accounts, like the auth bindings a transfer leaves out.
        if (field === "modelRoles" && value !== DEFAULT_CONTEXT_SETTINGS.modelRoles)
          throw new TypeError(INVALID);
        contextSettings({ [field]: value } as ControlObject);
      } catch {
        throw new TypeError(
          `${INVALID}: context.${field}: ${fixes[field] ?? "remove this unsupported field"}.`,
        );
      }
    }
    context = contextSettings(raw as ControlObject);
  }
  const document: PortableCoreProfile = {
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme, ...patch?.updates, ...(emptyColors ? { colors: {} } : {}) },
    instructions: { text },
    skills: ids === undefined ? {} : { selectedSkillIds: ids },
    ...(context === undefined ? {} : { context }),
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
  const unsafe = hasSecret(rawText, knownSecrets) || privatePath(rawText) !== undefined;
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
      context: Object.fromEntries(
        Object.entries(contextSettings(profile.sections.context.values)).filter(
          ([key]) => key !== "modelRoles",
        ),
      ),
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
