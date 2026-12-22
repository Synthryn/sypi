import { isRecord } from "../value-guards.ts";
/**
 * A setting a package declares for its own package settings in a profile (a base URL, a limit).
 * The host validates the declaration when it reads the manifest and every value before it is saved;
 * Settings > Plugins draws a form from it. A secret is never a field: it stays in `secretSettings`.
 * `id` is the key in the package's settings object; keys the manifest does not declare are kept as
 * they are.
 */
interface PluginSettingBase {
  readonly id: string;
  readonly label: string;
  readonly help?: string;
  /** `false` lets an agent read the value; absent or `true` hides it and refuses any agent change. */
  readonly sensitive?: boolean;
}
export type PluginSettingField = PluginSettingBase &
  (
    | { readonly kind: "text"; readonly default?: string; readonly maxLength?: number }
    | { readonly kind: "url"; readonly default?: string }
    | {
        readonly kind: "integer";
        readonly min: number;
        readonly max: number;
        readonly default?: number;
      }
    | { readonly kind: "boolean"; readonly default?: boolean }
    | { readonly kind: "choice"; readonly choices: readonly string[]; readonly default?: string }
  );

const PLUGIN_SETTINGS_MAX = 48;
const ID = /^[A-Za-z][A-Za-z0-9]{0,63}$/u;
/** A secret is kept in `secretSettings`, never in a profile's package settings. */
const SECRETLIKE = /secret|token|password|passwd|apikey|credential/iu;
const TEXT_MAX = 1024;
const CONTROL = /\p{Cc}/u;

/** The shortest `http(s)` URL form a package takes as a base address: no credentials, query or fragment, no trailing slash. */
function normalizedSettingUrl(value: string): string | undefined {
  if (value.length > 2048 || !URL.canParse(value) || !/^https?:\/\//iu.test(value))
    return undefined;
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) return undefined;
  return url.href.replace(/\/+$/u, "");
}

type PluginSettingResult =
  | { readonly ok: true; readonly value: string | number | boolean | undefined }
  | { readonly ok: false; readonly reason: string };

const fail = (reason: string): PluginSettingResult => ({ ok: false, reason });

/**
 * The value a field takes from what a person typed or toggled. `undefined` (blank text) removes
 * the key so the package's own default applies.
 */
export function coercePluginSetting(
  field: PluginSettingField,
  input: string | boolean,
): PluginSettingResult {
  if (field.kind === "boolean")
    return typeof input === "boolean" ? { ok: true, value: input } : fail("true or false");
  if (typeof input !== "string") return fail("text expected");
  const typed = input.trim();
  if (typed === "") return { ok: true, value: undefined };
  if (CONTROL.test(typed)) return fail("no control characters");
  switch (field.kind) {
    case "integer": {
      const n = Number(typed);
      return /^-?\d+$/u.test(typed) && Number.isSafeInteger(n) && n >= field.min && n <= field.max
        ? { ok: true, value: n }
        : fail(`a whole number from ${field.min} to ${field.max}`);
    }
    case "url": {
      const url = normalizedSettingUrl(typed);
      return url === undefined
        ? fail("an http(s) address without credentials, query or fragment")
        : { ok: true, value: url };
    }
    case "choice":
      return field.choices.includes(typed)
        ? { ok: true, value: typed }
        : fail(`one of ${field.choices.join(", ")}`);
    case "text":
      return typed.length <= (field.maxLength ?? TEXT_MAX)
        ? { ok: true, value: typed }
        : fail(`at most ${field.maxLength ?? TEXT_MAX} characters`);
  }
}

const short = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  value.trim() === value &&
  !CONTROL.test(value);

/** Up to 48 fields with unique ids, closed kinds, bounded labels and defaults that satisfy their own field; `undefined` when any is malformed. */
export function parsePluginSettings(value: unknown): readonly PluginSettingField[] | undefined {
  if (!Array.isArray(value) || value.length > PLUGIN_SETTINGS_MAX) return undefined;
  const parsed: PluginSettingField[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const kind = item["kind"];
    const extra =
      kind === "integer"
        ? ["min", "max"]
        : kind === "choice"
          ? ["choices"]
          : kind === "text"
            ? ["maxLength"]
            : kind === "url" || kind === "boolean"
              ? []
              : undefined;
    if (extra === undefined) return undefined;
    const allowed = ["id", "kind", "label", "help", "sensitive", "default", ...extra];
    if (!Object.keys(item).every((key) => allowed.includes(key))) return undefined;
    const { id, label, help, sensitive } = item;
    if (
      typeof id !== "string" ||
      !ID.test(id) ||
      SECRETLIKE.test(id) ||
      parsed.some((known) => known.id === id) ||
      !short(label, 64) ||
      (help !== undefined && !short(help, 256)) ||
      (sensitive !== undefined && typeof sensitive !== "boolean")
    )
      return undefined;
    const base = {
      id,
      label,
      ...(help === undefined ? {} : { help }),
      ...(typeof sensitive === "boolean" ? { sensitive } : {}),
    };
    let field: PluginSettingField;
    if (kind === "integer") {
      const { min, max } = item;
      if (
        typeof min !== "number" ||
        typeof max !== "number" ||
        !Number.isSafeInteger(min) ||
        !Number.isSafeInteger(max) ||
        min > max
      )
        return undefined;
      field = { ...base, kind, min, max };
    } else if (kind === "choice") {
      const choices = item["choices"];
      if (
        !Array.isArray(choices) ||
        choices.length < 2 ||
        choices.length > 16 ||
        !choices.every((c) => short(c, 64)) ||
        new Set(choices).size !== choices.length
      )
        return undefined;
      field = { ...base, kind, choices: choices };
    } else if (kind === "text") {
      const maxLength = item["maxLength"];
      if (
        maxLength !== undefined &&
        (typeof maxLength !== "number" ||
          !Number.isSafeInteger(maxLength) ||
          maxLength < 1 ||
          maxLength > TEXT_MAX)
      )
        return undefined;
      field = {
        ...base,
        kind,
        ...(maxLength === undefined ? {} : { maxLength }),
      };
    } else if (kind === "url" || kind === "boolean") {
      field = { ...base, kind };
    } else {
      return undefined;
    }
    const preset = item["default"];
    if (preset !== undefined) {
      if (field.kind === "boolean") {
        if (typeof preset !== "boolean") return undefined;
        field = { ...field, default: preset };
      } else if (field.kind === "integer") {
        if (typeof preset !== "number" || !coercePluginSetting(field, String(preset)).ok)
          return undefined;
        field = { ...field, default: preset };
      } else {
        if (typeof preset !== "string" || !coercePluginSetting(field, preset).ok) return undefined;
        field = { ...field, default: preset };
      }
    }
    parsed.push(field);
  }
  return parsed;
}
