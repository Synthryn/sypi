import type { AddressRuntime } from "./runtime.ts";
import type { SettingEntry } from "./types.ts";

/**
 * Runtime-owned address state, set at startup and by the trusted client's policy (never by a model
 * or package). A run copies `writes` when it is admitted, so a later change does not reach it.
 */
export class AddressServices {
  /** The user's `meta addresses: model writes` setting. */
  writes = false;
  /** The user's `replies a minute` setting; 0 turns `@reply` off. */
  replyPerMinute = 6;
  /** Client settings the runtime was told of; shown by `@settings` next to the profile's values. */
  policySettings: readonly SettingEntry[] = [];
  runtime: AddressRuntime | undefined;
}
