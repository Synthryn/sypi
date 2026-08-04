/**
 * Config surface: defensive per-extension profile-config reads with per-key
 * coercers, the name-based extension-gate edit API, and the raw profile
 * document read/write primitives they persist through.
 */

/** A per-key coercer/validator for a config block value. */
export type { ConfigCoercer, ConfigCoercers } from "../core/profile-config.ts";
/** Options for readExtConfig. */
export type { ReadExtConfigOptions } from "../core/profile-config.ts";
/** Read a per-extension profile config block defensively, one key at a time. */
export { readExtConfig } from "../core/profile-config.ts";
/** Drop the once-per-session config-warn dedupe (tests). */
export { resetExtConfigWarnings } from "../core/profile-config.ts";
/** Derive per-key coercers from a Typebox object schema (schema-typed config). */
export { coercersFromSchema } from "../core/profile-config.ts";
/** Options for the schema-typed readExtConfig overload. */
export type { ReadExtConfigSchemaOptions } from "../core/profile-config.ts";

/** The gate toggle shape persisted in the profile. */
export type { ToggleGate } from "../core/extension-gate-edit.ts";
/** What a gate edit does to a name: "allow" | "deny" | "clear". */
export type { GateAction } from "../core/extension-gate-edit.ts";
/** Options resolving the profile a gate edit applies to. */
export type { GateEditOptions } from "../core/extension-gate-edit.ts";
/** Does the active profile's extension gate allow `name`? */
export { gateAllows } from "../core/extension-gate-edit.ts";
/** Persist a gate edit to the active global profile and return the new gate. */
export { setGateEntry } from "../core/extension-gate-edit.ts";

/** Read a profile's stored body for the Settings workspace. */
export { readProfileDocument } from "../core/profile.ts";
/** Write one profile body atomically through the package state primitive. */
export { writeProfileDocument } from "../core/profile.ts";
