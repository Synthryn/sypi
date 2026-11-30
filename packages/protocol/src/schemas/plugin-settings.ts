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

export const PLUGIN_SETTINGS_MAX = 32;
const ID = /^[A-Za-z][A-Za-z0-9]{0,63}$/u;
/** A secret is kept in `secretSettings`, never in a profile's package settings. */
const SECRETLIKE = /secret|token|password|passwd|apikey|credential/iu;
const TEXT_MAX = 1024;
const CONTROL = /\p{Cc}/u;

/** The shortest `http(s)` URL form a package takes as a base address: no credentials, query or fragment, no trailing slash. */
export function normalizedSettingUrl(value: string): string | undefined {
  if (value.length > 2048 || !URL.canParse(value) || !/^https?:\/\//iu.test(value))
    return undefined;
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) return undefined;
  return url.href.replace(/\/+$/u, "");
}

export type PluginSettingResult =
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

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const short = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  value.trim() === value &&
  !CONTROL.test(value);

/** Up to 32 fields with unique ids, closed kinds, bounded labels and defaults that satisfy their own field; `undefined` when any is malformed. */
export function parsePluginSettings(value: unknown): readonly PluginSettingField[] | undefined {
  if (!Array.isArray(value) || value.length > PLUGIN_SETTINGS_MAX) return undefined;
  const parsed: PluginSettingField[] = [];
  for (const item of value) {
    const f = record(item);
    if (f === undefined) return undefined;
    const kind = f["kind"];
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
    const allowed = ["id", "kind", "label", "help", "default", ...extra];
    if (!Object.keys(f).every((key) => allowed.includes(key))) return undefined;
    const { id, label, help } = f;
    if (
      typeof id !== "string" ||
      !ID.test(id) ||
      SECRETLIKE.test(id) ||
      parsed.some((known) => known.id === id) ||
      !short(label, 64) ||
      (help !== undefined && !short(help, 256))
    )
      return undefined;
    const base = { id, label, ...(help === undefined ? {} : { help }) };
    let field: PluginSettingField;
    if (kind === "integer") {
      const { min, max } = f;
      if (
        !Number.isSafeInteger(min) ||
        !Number.isSafeInteger(max) ||
        (min as number) > (max as number)
      )
        return undefined;
      field = { ...base, kind, min: min as number, max: max as number };
    } else if (kind === "choice") {
      const choices = f["choices"];
      if (
        !Array.isArray(choices) ||
        choices.length < 2 ||
        choices.length > 16 ||
        !choices.every((c) => short(c, 64)) ||
        new Set(choices).size !== choices.length
      )
        return undefined;
      field = { ...base, kind, choices: choices as string[] };
    } else if (kind === "text") {
      const maxLength = f["maxLength"];
      if (
        maxLength !== undefined &&
        (!Number.isSafeInteger(maxLength) ||
          (maxLength as number) < 1 ||
          (maxLength as number) > TEXT_MAX)
      )
        return undefined;
      field = {
        ...base,
        kind,
        ...(maxLength === undefined ? {} : { maxLength: maxLength as number }),
      };
    } else {
      field = { ...base, kind: kind as "url" | "boolean" };
    }
    if (f["default"] !== undefined) {
      const d = f["default"];
      const ok =
        field.kind === "boolean"
          ? typeof d === "boolean"
          : field.kind === "integer"
            ? typeof d === "number" && coercePluginSetting(field, String(d)).ok
            : typeof d === "string" && coercePluginSetting(field, d).ok;
      if (!ok) return undefined;
      field = { ...field, default: d } as PluginSettingField;
    }
    parsed.push(field);
  }
  return parsed;
}
