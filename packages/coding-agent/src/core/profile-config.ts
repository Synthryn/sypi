/** Per-extension profile configuration coercion. */

import type { Static, TObject } from "typebox";
import { Check } from "typebox/value";

/**
 * A per-key coercer/validator: returns the accepted value, or `undefined` to
 * reject it (→ the key's default + one warning).
 */
export type ConfigCoercer<V> = (raw: unknown) => V | undefined;

/** A coercer per field of a config `T` — every key of the defaults is covered. */
export type ConfigCoercers<T> = {
  readonly [K in keyof T]: ConfigCoercer<T[K]>;
};

/** Schema form of readExtConfig: per-key coercers derived from a TypeBox Object schema. */
export interface ReadExtConfigSchemaOptions<T extends object> {
  /** TypeBox Object schema; one coercer per key, matching the schema's type. */
  schema: TObject;
  /** Defaults covering every key of the schema. */
  defaults: T;
  /** Same warn-once/onBadKey behavior as the coercer form. */
  options?: ReadExtConfigOptions;
}

export interface ReadExtConfigOptions {
  /**
   * Fired at most once per (scope, key) per session when a present value is
   * rejected. Wire to `ctx.ui.notify(message, "warning")`.
   */
  onBadKey?: (message: string, key: string) => void;
  /**
   * Namespace for the warn-dedupe and the message prefix — pass the block name
   * (e.g. "verify"). Keeps two extensions' same-named keys (both have `night`)
   * from cross-suppressing each other's one-shot warning.
   */
  scope?: string;
}

/** Keys already warned about this session, so a persistently-bad value nags once. */
const warnedConfigKeys = new Set<string>();

/** Drop the once-per-session config-warn dedupe (tests). */
export function resetExtConfigWarnings(): void {
  warnedConfigKeys.clear();
}

/** Render a rejected value for the warning without ever throwing (bigint/circular safe). */
function describeBadValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function warnBadKey(raw: unknown, key: string, options: ReadExtConfigOptions | undefined): void {
  if (options?.onBadKey === undefined) return;
  const scope = options.scope ?? "";
  const dedupe = `${scope}::${key}`;
  if (warnedConfigKeys.has(dedupe)) return; // one notice per key per session
  warnedConfigKeys.add(dedupe);
  const where = scope === "" ? key : `${scope}.${key}`;
  options.onBadKey(
    `profile setting "${where}" is invalid (got ${describeBadValue(raw)}) — using the default`,
    key,
  );
}

/**
 * Derive per-key {@link ConfigCoercers} from a TypeBox Object schema.
 *
 * Each coercer accepts exactly what the property schema accepts (string,
 * number/integer with bounds, boolean, array, enum/union of literals, object,
 * record — anything TypeBox can `Check`), rejecting present-but-malformed
 * values so readExtConfig falls back to the default and warns once. Strict by
 * design: it never type-coerces, matching the package's hand-rolled coercers.
 */
export function coercersFromSchema<S extends TObject>(schema: S): ConfigCoercers<Static<S>> {
  const coercers: Record<string, ConfigCoercer<unknown>> = {};
  for (const [key, propertySchema] of Object.entries(schema.properties)) {
    coercers[key] = (raw) => (Check(propertySchema, raw) ? raw : undefined);
  }
  return coercers as ConfigCoercers<Static<S>>;
}

/**
 * Read a per-extension profile config block defensively, one key at a time:
 * absent takes the default silently, a rejected value takes the default and
 * fires `onBadKey` once. Per-key so one bad subfield can't discard the rest.
 */
export function readExtConfig<T extends object>(
  block: unknown,
  coercers: ConfigCoercers<T>,
  defaults: T,
  options?: ReadExtConfigOptions,
): T;
/** Schema form: `readExtConfig(block, { schema, defaults, options })` derives per-key coercers. */
export function readExtConfig<T extends object>(
  block: unknown,
  config: ReadExtConfigSchemaOptions<T>,
): T;
export function readExtConfig<T extends object>(
  block: unknown,
  coercersOrConfig: ConfigCoercers<T> | ReadExtConfigSchemaOptions<T>,
  defaults?: T,
  options?: ReadExtConfigOptions,
): T {
  if (isSchemaConfig<T>(coercersOrConfig)) {
    // The caller's `defaults: T` asserts the schema's Static type is T.
    return readExtConfigWithCoercers(
      block,
      coercersFromSchema(coercersOrConfig.schema) as ConfigCoercers<T>,
      coercersOrConfig.defaults,
      coercersOrConfig.options,
    );
  }
  return readExtConfigWithCoercers(block, coercersOrConfig, defaults as T, options);
}

/** Runtime discriminator: the schema form always carries object-valued schema/defaults. */
function isSchemaConfig<T extends object>(
  value: ConfigCoercers<T> | ReadExtConfigSchemaOptions<T>,
): value is ReadExtConfigSchemaOptions<T> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as ReadExtConfigSchemaOptions<T>;
  return (
    typeof candidate.schema === "object" &&
    candidate.schema !== null &&
    typeof candidate.defaults === "object" &&
    candidate.defaults !== null
  );
}

function readExtConfigWithCoercers<T extends object>(
  block: unknown,
  coercers: ConfigCoercers<T>,
  defaults: T,
  options?: ReadExtConfigOptions,
): T {
  const record =
    typeof block === "object" && block !== null ? (block as Record<string, unknown>) : undefined;
  const defaultsRecord = defaults as Record<string, unknown>;
  const coercersRecord = coercers as Record<string, ConfigCoercer<unknown>>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(defaultsRecord)) {
    const fallback = defaultsRecord[key];
    const raw = record?.[key];
    if (raw === undefined) {
      out[key] = fallback; // absent — the default, silently (not a mistype)
      continue;
    }
    const coerced = coercersRecord[key]?.(raw);
    if (coerced === undefined) {
      warnBadKey(raw, key, options); // present but rejected — default + one warn
      out[key] = fallback;
      continue;
    }
    out[key] = coerced;
  }
  return out as T;
}
