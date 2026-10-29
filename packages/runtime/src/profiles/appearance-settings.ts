import {
  isPluginSlotSelections,
  type PluginSlotSelection,
} from "../../../protocol/src/plugin-customization-contract.ts";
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
  | "sidebar"
  | "contextUsage"
  | "subscriptionUsage"
  | "contrast"
  | "spacing"
  | "textDisplay"
  | `colors.${AppearanceColorRole}`;

export interface OptionalAppearanceSettings {
  readonly hostLayout?: readonly PluginSlotSelection[];
  readonly sidebar?: SidebarLayoutV1;
  readonly contextUsage?: "show" | "hide";
  readonly subscriptionUsage?: "show" | "hide";
  readonly colors?: Readonly<Partial<Record<AppearanceColorRole, string>>>;
  readonly contrast?: "normal" | "high";
  readonly spacing?: "compact" | "comfortable";
  readonly textDisplay?: "unicode" | "ascii";
}

export interface SidebarLayoutV1 {
  readonly version: 1;
  readonly rails?: Readonly<
    Record<"left" | "right", { readonly width: number; readonly collapsed: boolean }>
  >;
  readonly modules: readonly {
    readonly key: "core.runtime-context" | "core.approvals";
    readonly visible: boolean;
    readonly side: "left" | "right";
    readonly position: number;
    readonly expanded: boolean;
  }[];
}

export type SidebarValidation =
  | { readonly status: "absent" }
  | { readonly status: "valid"; readonly value: SidebarLayoutV1 }
  | {
      readonly status: "invalid";
      readonly reason: "invalid-sidebar" | "unsupported-sidebar-version";
    };

export function normalizeSidebarRailWidth(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(16, Math.min(40, Math.round(value)))
    : 20;
}

/** Read compatibility only; write and import boundaries must validate the original value. */
export function normalizeSidebarRailWidths<T>(value: T): T {
  if (!record(value) || !record(value["rails"])) return value;
  const rails = value["rails"];
  const normalized = { ...rails };
  for (const side of ["left", "right"]) {
    const rail = rails[side];
    if (record(rail))
      normalized[side] = { ...rail, width: normalizeSidebarRailWidth(rail["width"]) };
  }
  return { ...value, rails: normalized };
}

/** Read compatibility only; malformed module expansion never changes placement or identity. */
export function normalizePluginModuleExpansion<T>(value: T): T {
  if (!Array.isArray(value)) return value;
  return value.map((slot: unknown) => {
    if (!record(slot) || !Array.isArray(slot["contents"])) return slot;
    return {
      ...slot,
      contents: slot["contents"].map((item: unknown) =>
        record(item) && Object.hasOwn(item, "expanded") && typeof item["expanded"] !== "boolean"
          ? { ...item, expanded: true }
          : item,
      ),
    };
  }) as T;
}

export function validateSidebarLayout(value: unknown): SidebarValidation {
  if (value === undefined) return { status: "absent" };
  if (!record(value)) return { status: "invalid", reason: "invalid-sidebar" };
  if (Object.hasOwn(value, "version") && value["version"] !== 1)
    return { status: "invalid", reason: "unsupported-sidebar-version" };
  const modules = value["modules"];
  if (
    value["version"] !== 1 ||
    Object.keys(value).some((key) => !["version", "modules", "rails"].includes(key)) ||
    !Array.isArray(modules) ||
    modules.length > 32
  )
    return { status: "invalid", reason: "invalid-sidebar" };
  if (value["rails"] !== undefined) {
    const rails = value["rails"];
    if (!record(rails) || Object.keys(rails).length !== 2)
      return { status: "invalid", reason: "invalid-sidebar" };
    for (const side of ["left", "right"]) {
      const rail = rails[side];
      if (
        !record(rail) ||
        Object.keys(rail).length !== 2 ||
        typeof rail["width"] !== "number" ||
        !Number.isInteger(rail["width"]) ||
        rail["width"] < 16 ||
        rail["width"] > 40 ||
        typeof rail["collapsed"] !== "boolean"
      )
        return { status: "invalid", reason: "invalid-sidebar" };
    }
  }
  const keys = new Set<string>();
  for (const module of modules) {
    if (
      !record(module) ||
      Object.keys(module).length !== 5 ||
      (module["key"] !== "core.runtime-context" && module["key"] !== "core.approvals") ||
      keys.has(module["key"]) ||
      typeof module["visible"] !== "boolean" ||
      typeof module["expanded"] !== "boolean" ||
      (module["side"] !== "left" && module["side"] !== "right") ||
      typeof module["position"] !== "number" ||
      !Number.isInteger(module["position"]) ||
      module["position"] < 0 ||
      module["position"] > 31
    )
      return { status: "invalid", reason: "invalid-sidebar" };
    keys.add(module["key"]);
  }
  return { status: "valid", value: value as unknown as SidebarLayoutV1 };
}

export interface AppearanceSettingsPatch {
  readonly profileId: string;
  readonly updates?: OptionalAppearanceSettings;
  readonly clear?: readonly AppearanceSettingName[];
}

export const OPTIONAL_APPEARANCE_SCHEMA_FIELDS = {
  contextUsage: { kind: "string" },
  subscriptionUsage: { kind: "string" },
  sidebar: {
    kind: "object",
    fields: {
      version: { kind: "number", required: true },
      rails: {
        kind: "object",
        fields: {
          left: {
            kind: "object",
            fields: {
              width: { kind: "number", required: true },
              collapsed: { kind: "boolean", required: true },
            },
            required: true,
          },
          right: {
            kind: "object",
            fields: {
              width: { kind: "number", required: true },
              collapsed: { kind: "boolean", required: true },
            },
            required: true,
          },
        },
      },
      modules: {
        kind: "array",
        required: true,
        item: {
          kind: "object",
          fields: {
            key: { kind: "string", required: true },
            visible: { kind: "boolean", required: true },
            side: { kind: "string", required: true },
            position: { kind: "number", required: true },
            expanded: { kind: "boolean", required: true },
          },
        },
      },
    },
  },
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
  "sidebar",
  "contextUsage",
  "subscriptionUsage",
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
        (key) =>
          ![
            "colors",
            "contrast",
            "spacing",
            "textDisplay",
            "sidebar",
            "contextUsage",
            "subscriptionUsage",
            "hostLayout",
          ].includes(key),
      )
    )
      return undefined;

    const parsed: {
      hostLayout?: readonly PluginSlotSelection[];
      sidebar?: SidebarLayoutV1;
      contextUsage?: "show" | "hide";
      subscriptionUsage?: "show" | "hide";
      colors?: Partial<Record<AppearanceColorRole, string>>;
      contrast?: "normal" | "high";
      spacing?: "compact" | "comfortable";
      textDisplay?: "unicode" | "ascii";
    } = {};

    if (Object.hasOwn(raw, "hostLayout")) {
      if (!isPluginSlotSelections(raw["hostLayout"])) return undefined;
      parsed.hostLayout = structuredClone(raw["hostLayout"]);
      updatedNames.add("hostLayout");
    }
    if (Object.hasOwn(raw, "sidebar")) {
      const sidebar = validateSidebarLayout(raw["sidebar"]);
      if (sidebar.status !== "valid") return undefined;
      parsed.sidebar = sidebar.value;
      updatedNames.add("sidebar");
    }

    if (Object.hasOwn(raw, "contextUsage")) {
      if (!enumValue(raw["contextUsage"], ["show", "hide"])) return undefined;
      parsed.contextUsage = raw["contextUsage"];
      updatedNames.add("contextUsage");
    }
    if (Object.hasOwn(raw, "subscriptionUsage")) {
      if (!enumValue(raw["subscriptionUsage"], ["show", "hide"])) return undefined;
      parsed.subscriptionUsage = raw["subscriptionUsage"];
      updatedNames.add("subscriptionUsage");
    }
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
