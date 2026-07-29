/**
 * sypi-view/config — the domain's tunables, read off the active profile's
 * `view` block: absent takes the default silently, present-but-invalid takes
 * the default and fires a one-shot warning.
 */
import {
  activeProfile,
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  readProfile,
} from "../../core/profile.ts";

export interface ViewConfig {
  /** Picker list cap: this is a menu, not an index, so a modest number suffices. */
  maxMdFiles: number;
}

export const DEFAULT_VIEW_CONFIG: ViewConfig = { maxMdFiles: 500 };

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<ViewConfig> = { maxMdFiles: coercePositiveInt };

export function readViewConfig(cwd: string): ViewConfig {
  const profile = readProfile(activeProfile(cwd));
  return readExtConfig(profile?.view, COERCERS, DEFAULT_VIEW_CONFIG, { scope: "view" });
}
