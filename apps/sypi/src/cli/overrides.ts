import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { profilesActive, SETTINGS, themeId } from "../config/definitions.ts";
import type { SettingDefinition, SettingsRegistry } from "../config/registry.ts";
import { Settings } from "../config/settings.ts";
import type { LaunchArguments } from "../runtime/launch-args.ts";
import { UsageError } from "./usage.ts";

/** The text of a command-line value as the setting's own type. */
function coerce(definition: SettingDefinition, raw: string): unknown {
  switch (definition.type) {
    case "boolean":
      if (raw === "true" || raw === "false") return raw === "true";
      throw new UsageError(`${definition.id} must be true or false`);
    case "integer":
      return /^-?\d+$/u.test(raw) ? Number(raw) : raw;
    case "object":
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        throw new UsageError(`${definition.id} takes one line of JSON`);
      }
    default:
      return raw;
  }
}

/**
 * The values `--set` and the aliasing flags give, checked by each setting's own parser. Only a
 * setting whose scopes include `live` may be set for one run: a sensitive setting that does not
 * allow it is refused here, not weakened.
 */
export function resolveOverrides(
  registry: SettingsRegistry,
  given: readonly { readonly id: string; readonly raw: string }[],
): Map<string, unknown> {
  const resolved = new Map<string, unknown>();
  for (const { id, raw } of given) {
    const definition = registry.get(id);
    if (definition === undefined) throw new UsageError(`${id} is not a setting`);
    if (!definition.scopes.includes("live")) {
      throw new UsageError(`${id} cannot be set for one run; change it in Settings`);
    }
    const checked = definition.parse(coerce(definition, raw));
    if ("error" in checked) throw new UsageError(`${id} ${checked.error}`);
    resolved.set(id, checked.value);
  }
  return resolved;
}

/** What approve-all means, said before it is chosen anywhere outside the Settings page. */
export const APPROVE_ALL_WARNING =
  "WARNING: approve-all means no command asks first, including commands that delete or overwrite files. Only critical commands still ask: deleting a system or home folder, wiping a disk, force-pushing or shutting down.\n";

/** What is printed to stderr before the UI opens, for overrides that lower a safeguard. */
export function overrideWarnings(resolved: ReadonlyMap<string, unknown>): string[] {
  return resolved.get("runtime.commandApproval") === "approve-all" ? [APPROVE_ALL_WARNING] : [];
}

/**
 * The settings of this run: the layers on disk (or the one `--config` file) under the active
 * profile and this run's overrides, whose warnings are printed before anything is drawn.
 */
export function openSettings(
  args: Pick<LaunchArguments, "config" | "overrides" | "theme">,
  where: { readonly home: string; readonly workspace: string },
  onError: (error: unknown) => void,
): Settings {
  const overrides = resolveOverrides(SETTINGS, args.overrides);
  for (const warning of overrideWarnings(overrides)) process.stderr.write(warning);
  if (args.config !== undefined && !existsSync(args.config)) {
    throw new Error(`cannot read config ${args.config}: no such file`);
  }
  const settings = new Settings({
    registry: SETTINGS,
    onError,
    ...where,
    overrides,
    ...(args.config === undefined ? {} : { globalFile: resolve(args.config) }),
  });
  settings.useProfile(settings.get(profilesActive) || undefined);
  if (args.theme !== undefined) {
    const result = settings.set(themeId, args.theme);
    if (!result.ok) throw new Error(result.message);
  }
  return settings;
}
