import { resolveEffectiveProfileWithWarning, type EffectiveProfileOptions } from "./profile.ts";

const RULESET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const DEFAULT_RULESET = "personal";

export type PermissionProfileSelection =
  | { readonly ok: true; readonly ruleset: string }
  | { readonly ok: false; readonly message: string };

/**
 * Resolve one validated global ruleset name from the host-trusted effective
 * profile. The same name scopes both permission rules and guard state.
 */
export function resolvePermissionProfile(
  options: EffectiveProfileOptions,
): PermissionProfileSelection {
  const effective = resolveEffectiveProfileWithWarning(options);
  if (effective.warning !== undefined) return { ok: false, message: effective.warning.message };
  const selected = effective.profile.body["permissions"];
  if (selected === undefined) return { ok: true, ruleset: DEFAULT_RULESET };
  if (typeof selected !== "string" || !RULESET_NAME_PATTERN.test(selected)) {
    return {
      ok: false,
      message:
        'permissions: profile "permissions" must be a single ruleset name using letters, digits, dots, underscores, or dashes',
    };
  }
  return { ok: true, ruleset: selected };
}
