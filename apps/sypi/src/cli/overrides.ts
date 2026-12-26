import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { profilesActive, SETTINGS } from "../config/definitions.ts";
import type { SettingDefinition, SettingsRegistry } from "../config/registry.ts";
import { Settings } from "../config/settings.ts";
import type { LaunchArguments } from "../runtime/launch-args.ts";
import { UsageError } from "./usage.ts";
import { writeStderr } from "../terminal-text.ts";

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
 * Only settings with the `live` scope may be overridden for one run: a sensitive setting without
 * it is refused, not weakened.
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

export const APPROVE_ALL_WARNING =
  "WARNING: with approve-all, a command you saved a permission for runs without asking, and so does whatever a provider's own agent asks permission for, including deleting or overwriting files. Other commands still ask, and critical ones always do: deleting a system or home folder, wiping a disk, force-pushing or shutting down.\n";

export function overrideWarnings(resolved: ReadonlyMap<string, unknown>): string[] {
  return resolved.get("runtime.commandApproval") === "approve-all" ? [APPROVE_ALL_WARNING] : [];
}

/** The settings of one run; override warnings are printed before anything is drawn. */
export function openSettings(
  args: Pick<LaunchArguments, "config" | "overrides">,
  where: { readonly home: string; readonly workspace: string },
  onError: (error: unknown) => void,
): Settings {
  const overrides = resolveOverrides(SETTINGS, args.overrides);
  for (const warning of overrideWarnings(overrides)) writeStderr(warning);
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
  return settings;
}
