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
/** Narrow a raw gate block (e.g. `extensions` or `skills`) into a gate. */
export { parseToggleGate } from "../core/profile.ts";

/** Read a profile's stored body for the Settings workspace. */
export { readProfileDocument } from "../core/profile.ts";
/** Write one profile body atomically through the package state primitive. */
export { writeProfileDocument } from "../core/profile.ts";

/** The whole profile file schema: permissive, unknown keys pass. */
export { PROFILE_DOC_SCHEMA } from "../core/profile-schema.ts";
/** A profile: its file name plus every field the schema declares. */
export type { Profile } from "../core/profile-schema.ts";
/** Everything wrong with an already-parsed profile body, per key. */
export { profileDiagnostics } from "../core/profile-schema.ts";

// ── active profile and thinking level ──

/** The default/neutral profile name. */
export { DEFAULT_PROFILE } from "../core/profile.ts";
/** List stored profile names without creating state. */
export { listStoredProfileNames } from "../core/profile.ts";
/** Resolve the active profile name for one cwd (trusted project layer aware). */
export { resolveActiveProfileName } from "../core/profile.ts";
/** Atomically switch the active profile and notify listeners. */
export { setActiveProfile } from "../core/profile.ts";
/** The child-prompt thinking level (`off`…`max`), clamped to model capability. */
export type { ThinkingLevel } from "@synthryn/sypi-agent-core";
