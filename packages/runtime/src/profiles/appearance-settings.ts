import type { FieldSchema } from "./resolve.ts";

export const APPEARANCE_COLOR_ROLES = [
  "canvas",
  "surface",
  "raised",
  "ink",
  "indigo",
  "mist",
  "muted",
  "coral",
  "border",
] as const;

export type AppearanceColorRole = (typeof APPEARANCE_COLOR_ROLES)[number];
export type AppearanceSettingName =
  | "contrast"
  | "spacing"
  | "textDisplay"
  | `colors.${AppearanceColorRole}`;

export interface OptionalAppearanceSettings {
  readonly colors?: Readonly<Partial<Record<AppearanceColorRole, string>>>;
  readonly contrast?: "normal" | "high";
  readonly spacing?: "compact" | "comfortable";
  readonly textDisplay?: "unicode" | "ascii";
}

export interface AppearanceSettingsPatch {
  readonly profileId: string;
  readonly updates?: OptionalAppearanceSettings;
  readonly clear?: readonly AppearanceSettingName[];
}

export const OPTIONAL_APPEARANCE_SCHEMA_FIELDS = {
  colors: {
    kind: "object",
    fields: {
      canvas: { kind: "string" },
      surface: { kind: "string" },
      raised: { kind: "string" },
      ink: { kind: "string" },
      indigo: { kind: "string" },
      mist: { kind: "string" },
      muted: { kind: "string" },
      coral: { kind: "string" },
      border: { kind: "string" },
    },
  },
  contrast: { kind: "string" },
  spacing: { kind: "string" },
  textDisplay: { kind: "string" },
} as const satisfies Readonly<Record<string, FieldSchema>>;

const COLOR_ROLE_SET = new Set<string>(APPEARANCE_COLOR_ROLES);
const CLEARABLE_SETTING_SET = new Set<string>([
  "contrast",
  "spacing",
  "textDisplay",
  ...APPEARANCE_COLOR_ROLES.map((role) => `colors.${role}`),
]);
const COLOR_VALUE = /^#[\da-f]{6}$/iu;

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function isColorRole(value: string): value is AppearanceColorRole {
  return COLOR_ROLE_SET.has(value);
}

function isSettingName(value: string): value is AppearanceSettingName {
  return CLEARABLE_SETTING_SET.has(value);
}

function enumValue<const T extends readonly string[]>(
  value: unknown,
  choices: T,
): value is T[number] {
  return typeof value === "string" && choices.includes(value);
}

/** Validates the private-user RPC payload before the caller opens or changes a draft. */
export function parseAppearanceSettingsPatch(value: unknown): AppearanceSettingsPatch | undefined {
  if (!record(value) || !identifier(value["profileId"])) return undefined;
  const topKeys = Object.keys(value);
  if (
    topKeys.some((key) => key !== "profileId" && key !== "updates" && key !== "clear") ||
    (!Object.hasOwn(value, "updates") && !Object.hasOwn(value, "clear"))
  ) {
    return undefined;
  }

  let updates: OptionalAppearanceSettings | undefined;
  const updatedNames = new Set<string>();
  if (Object.hasOwn(value, "updates")) {
    const raw = value["updates"];
    if (!record(raw) || Object.keys(raw).length === 0) return undefined;
    if (
      Object.keys(raw).some(
        (key) => !["colors", "contrast", "spacing", "textDisplay"].includes(key),
      )
    )
      return undefined;

    const parsed: {
      colors?: Partial<Record<AppearanceColorRole, string>>;
      contrast?: "normal" | "high";
      spacing?: "compact" | "comfortable";
      textDisplay?: "unicode" | "ascii";
    } = {};

    if (Object.hasOwn(raw, "colors")) {
      const rawColors = raw["colors"];
      if (!record(rawColors) || Object.keys(rawColors).length === 0) return undefined;
      const colors: Partial<Record<AppearanceColorRole, string>> = {};
      for (const [role, color] of Object.entries(rawColors)) {
        if (!isColorRole(role) || typeof color !== "string" || !COLOR_VALUE.test(color))
          return undefined;
        colors[role] = color;
        updatedNames.add(`colors.${role}`);
      }
      parsed.colors = colors;
    }
    if (Object.hasOwn(raw, "contrast")) {
      if (!enumValue(raw["contrast"], ["normal", "high"])) return undefined;
      parsed.contrast = raw["contrast"];
      updatedNames.add("contrast");
    }
    if (Object.hasOwn(raw, "spacing")) {
      if (!enumValue(raw["spacing"], ["compact", "comfortable"])) return undefined;
      parsed.spacing = raw["spacing"];
      updatedNames.add("spacing");
    }
    if (Object.hasOwn(raw, "textDisplay")) {
      if (!enumValue(raw["textDisplay"], ["unicode", "ascii"])) return undefined;
      parsed.textDisplay = raw["textDisplay"];
      updatedNames.add("textDisplay");
    }
    updates = parsed;
  }

  let clear: AppearanceSettingName[] | undefined;
  if (Object.hasOwn(value, "clear")) {
    const raw = value["clear"];
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > CLEARABLE_SETTING_SET.size)
      return undefined;
    const names = new Set<string>();
    for (const name of raw) {
      if (typeof name !== "string" || !isSettingName(name) || names.has(name)) return undefined;
      if (updatedNames.has(name)) return undefined;
      names.add(name);
    }
    clear = raw;
  }

  return {
    profileId: value["profileId"],
    ...(updates === undefined ? {} : { updates }),
    ...(clear === undefined ? {} : { clear }),
  };
}
