/**
 * Settings surface: the host SettingsManager for global settings toggles.
 * Global settings are host-owned state, so extensions read/write them through
 * the same manager the product uses rather than editing settings files.
 */

/** Host settings manager: read/write global settings through the product storage. */
export { SettingsManager } from "../core/settings-manager.ts";
/** Options accepted by SettingsManager.create. */
export type { SettingsManagerCreateOptions } from "../core/settings-manager.ts";
