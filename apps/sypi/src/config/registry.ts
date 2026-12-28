import { settingText } from "./setting-text.ts";

/** Layers a value can come from, lowest precedence first (the built-in default sits below all). */
export const SCOPES = ["global", "project", "profile", "live"] as const;
export type Scope = (typeof SCOPES)[number];

export interface SettingUi {
  readonly tab: string;
  readonly group: string;
  readonly label: string;
}

type SettingType = "boolean" | "integer" | "string" | "enum" | "object";

/** Where a setting makes sense: the platforms, a graphics terminal, another setting's value (all that are given must hold). */
export interface Applies {
  readonly platform?: readonly string[];
  readonly graphics?: true;
  readonly setting?: { readonly id: string; readonly value: unknown };
}

/** `ordered`: a comma list of `options`, each on or off, in order; `limits`: a table of provider id to a whole-number cap. */
export type ListEditor =
  | { readonly kind: "ordered"; readonly options: readonly string[] }
  | { readonly kind: "limits"; readonly min: number; readonly max: number };

export interface SettingDefinition<T = unknown> {
  /** `table.key`: the TOML table and key the value is written under. */
  readonly id: string;
  readonly type: SettingType;
  readonly default: T;
  readonly description: string;
  readonly ui: SettingUi;
  /** Layers allowed to set it; a value in any other layer is reported and ignored. */
  readonly scopes: readonly Scope[];
  /** Runs a program, reaches a URL or weakens a protection or consent: never set by a project file. */
  readonly sensitive: boolean;
  /** False: a changed value waits for a restart and is reported as pending instead of applied. */
  readonly hot: boolean;
  /** A key chord: the Settings page records the next key pressed instead of editing text. */
  readonly chord?: boolean;
  readonly options?: readonly string[];
  /** Words shown for options whose id reads badly; the others show the id with its first letter capitalised and hyphens as spaces. */
  readonly labels?: Readonly<Partial<Record<string, string>>>;
  readonly min?: number;
  readonly max?: number;
  /** The row is listed only where this holds; a search still finds it. */
  readonly applies?: Applies;
  /** SyPi's own bookkeeping, kept in the file but never listed on the Settings page. */
  readonly internal?: boolean;
  /** Enter opens a toggle-and-reorder list or a per-provider table instead of a text editor. */
  readonly editor?: ListEditor;
  /** Validates an untrusted value; the error names what is wrong without the key. */
  readonly parse: (value: unknown) => { readonly value: T } | { readonly error: string };
}

interface Common<T> {
  readonly id: string;
  readonly default: T;
  readonly description: string;
  readonly ui: SettingUi;
  readonly scopes?: readonly Scope[];
  readonly hot?: boolean;
  readonly chord?: boolean;
  readonly internal?: boolean;
}

/** Builds one definition; `checkDefinition` (run over the whole registry by its test) vets the id and default, which startup does not pay for. */
function define<T>(
  spec: Common<T>,
  type: SettingType,
  parse: SettingDefinition<T>["parse"],
  extra: {
    readonly options?: readonly string[];
    readonly labels?: Readonly<Partial<Record<string, string>>>;
    readonly min?: number;
    readonly max?: number;
  } = {},
): SettingDefinition<T> {
  return {
    id: spec.id,
    type,
    default: spec.default,
    get description() {
      return settingText(spec.description);
    },
    ui: spec.ui,
    scopes: spec.scopes ?? SCOPES,
    sensitive: false,
    hot: spec.hot ?? true,
    ...(spec.chord === true ? { chord: true } : {}),
    ...(spec.internal === true ? { internal: true } : {}),
    ...extra,
    parse,
  };
}

/** A copy with `patch` on top. A spread would call the description getter and read the wording. */
const derived = <T>(
  definition: SettingDefinition<T>,
  patch: Partial<SettingDefinition<T>>,
): SettingDefinition<T> =>
  Object.defineProperties(
    {},
    {
      ...Object.getOwnPropertyDescriptors(definition),
      ...Object.getOwnPropertyDescriptors(patch),
    },
  ) as SettingDefinition<T>;

/**
 * Marks a setting that names a program, reaches a URL or path data is sent to, or weakens a
 * protection or a consent. A repository writes its own `.sypi/*.toml`, so such a setting takes only
 * the trusted layers: a project file that sets it is reported and the value ignored.
 */
export const sensitive = <T>(definition: SettingDefinition<T>): SettingDefinition<T> =>
  derived(definition, {
    sensitive: true,
    scopes: definition.scopes.filter((scope) => scope !== "project"),
  });

export const appliesWhen = <T>(
  definition: SettingDefinition<T>,
  applies: Applies,
): SettingDefinition<T> => derived(definition, { applies });

/**
 * Accepts a list word the setting used to show, `from`, and loads it as `to`, so a config saved
 * before a rename keeps working and is written back with the new word. Name only `to` in the default
 * and the format hint.
 */
export const renamesWord = (
  definition: SettingDefinition<string>,
  from: string,
  to: string,
): SettingDefinition<string> => {
  const word = new RegExp(`\\b${from}\\b`, "gu");
  return derived(definition, {
    parse: (value) => {
      const checked = definition.parse(value);
      return "error" in checked ? checked : { value: checked.value.replace(word, to) };
    },
  });
};

export const withEditor = <T>(
  definition: SettingDefinition<T>,
  editor: ListEditor,
): SettingDefinition<T> => derived(definition, { editor });

export const boolSetting = (spec: Common<boolean>): SettingDefinition<boolean> =>
  define(spec, "boolean", (v) =>
    typeof v === "boolean" ? { value: v } : { error: "must be true or false" },
  );

export function intSetting(
  spec: Common<number> & { readonly min: number; readonly max: number },
): SettingDefinition<number> {
  return define(
    spec,
    "integer",
    (v) =>
      typeof v === "number" && Number.isInteger(v) && v >= spec.min && v <= spec.max
        ? { value: v }
        : { error: `must be a whole number from ${spec.min} to ${spec.max}` },
    { min: spec.min, max: spec.max },
  );
}

/** Text; `pattern` (with `expect` naming it) restricts it, `empty` allows the empty string. */
export function textSetting(
  spec: Common<string> & {
    readonly empty?: boolean;
    readonly pattern?: RegExp;
    readonly expect?: string;
  },
): SettingDefinition<string> {
  return define(spec, "string", (v) => {
    if (typeof v !== "string") return { error: "must be a string" };
    if (v === "") {
      return spec.empty === true ? { value: v } : { error: "must not be empty" };
    }
    if (spec.pattern !== undefined && !spec.pattern.test(v)) {
      return { error: `must be ${spec.expect ?? "in the expected format"}` };
    }
    return { value: v };
  });
}

export function choiceSetting<const O extends readonly string[]>(
  spec: Common<O[number]> & {
    readonly options: O;
    readonly labels?: Readonly<Partial<Record<O[number], string>>>;
  },
): SettingDefinition<O[number]> {
  return define(
    spec,
    "enum",
    (v) =>
      typeof v === "string" && spec.options.includes(v)
        ? { value: v }
        : { error: `must be one of ${spec.options.map((o) => `"${o}"`).join(", ")}` },
    { options: spec.options, ...(spec.labels === undefined ? {} : { labels: spec.labels }) },
  );
}

/** A structured value (a TOML sub-table) checked by `parse`. */
export function objectSetting<T extends object>(
  spec: Common<T> & { readonly parse: SettingDefinition<T>["parse"] },
): SettingDefinition<T> {
  return define(spec, "object", spec.parse);
}

/** Reads one setting's effective value. */
export type ReadSetting = <T>(definition: SettingDefinition<T>) => T;

export const commaList = (value: string): string[] =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

export const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The problem with a definition's id or default, if any. */
export function checkDefinition(definition: SettingDefinition): string | undefined {
  if (!/^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/u.test(definition.id)) {
    return `setting id "${definition.id}" must be table.key`;
  }
  const checked = definition.parse(definition.default);
  return "error" in checked
    ? `default of ${definition.id} is invalid: ${checked.error}`
    : undefined;
}

export interface SettingsRegistry {
  readonly definitions: readonly SettingDefinition[];
  get(id: string): SettingDefinition | undefined;
}

export function createRegistry(definitions: readonly SettingDefinition[]): SettingsRegistry {
  const byId = new Map<string, SettingDefinition>();
  for (const definition of definitions) {
    if (byId.has(definition.id)) throw new Error(`setting ${definition.id} is defined twice`);
    byId.set(definition.id, definition);
  }
  return { definitions: [...definitions], get: (id) => byId.get(id) };
}
