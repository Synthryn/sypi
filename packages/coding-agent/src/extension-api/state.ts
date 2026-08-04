/**
 * State surface: the product-owned state roots (global, per-project, and per
 * domain), atomic JSON-object reads/writes, and the scoped-settings contracts
 * exposed through the extension context.
 */

/** Lazily create the product state root with owner-only permissions. */
export { productStateDir } from "../core/state-paths.ts";
/** Stable directory key for state scoped to one absolute project path. */
export { projectStateKey } from "../core/state-paths.ts";
/** Lazily create a per-project extension state directory below product state. */
export { projectStateDir } from "../core/state-paths.ts";
/** Lazily create one extension's global state collection below product state. */
export { extensionStateDir } from "../core/state-paths.ts";

/** A JSON object used as atomic state. */
export type { JsonObject } from "../core/atomic-state.ts";
/** Read one atomic state object; undefined when absent or unparsable. */
export { readAtomicStateObject } from "../core/atomic-state.ts";
/** Atomically update one state object with private permissions. */
export { updateAtomicStateObject } from "../core/atomic-state.ts";
