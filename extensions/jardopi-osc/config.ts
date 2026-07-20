/**
 * jardopi-osc/config — read the extension's toggles off the active profile.
 *
 * The switches live under an `osc` key in the profile JSON. Core's `Profile`
 * type does not declare that key, so we read it defensively (mirroring
 * jardopi-verify): narrow the profile to `unknown`, validate its `osc`
 * sub-object against a local Typebox schema, and fall back to code defaults on
 * anything missing or malformed. There is NO command — every switch is a profile
 * setting, where the rest of jardopi's tunables live.
 *
 * Defaults are conservative: all three OFF. These are terminal writes to a
 * shared stream, so they stay opt-in until the user turns them on for a profile.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

/** Resolved OSC toggles (every field defaulted). */
export interface OscConfig {
  /** OSC 8: wrap `file:line` citations in tool results as clickable links. */
  hyperlinks: boolean;
  /** OSC 133: emit prompt/output/finished scrollback marks around each turn. */
  marks: boolean;
  /** OSC 9;4: drive dock/taskbar/tab progress across an agent run. */
  progress: boolean;
}

export const DEFAULT_CONFIG: OscConfig = {
  hyperlinks: false,
  marks: false,
  progress: false,
};

const OSC_SCHEMA = Type.Object({
  hyperlinks: Type.Optional(Type.Boolean()),
  marks: Type.Optional(Type.Boolean()),
  progress: Type.Optional(Type.Boolean()),
});

/** The subset of profile fields this extension reads (core's Profile omits `osc`). */
type RawOsc = {
  hyperlinks?: boolean;
  marks?: boolean;
  progress?: boolean;
};

/** Merge a validated raw config over the defaults, dropping `undefined` fields. */
export function resolveConfig(raw: RawOsc | undefined): OscConfig {
  if (raw === undefined) return DEFAULT_CONFIG;
  return {
    hyperlinks: raw.hyperlinks ?? DEFAULT_CONFIG.hyperlinks,
    marks: raw.marks ?? DEFAULT_CONFIG.marks,
    progress: raw.progress ?? DEFAULT_CONFIG.progress,
  };
}

/**
 * Read the active profile's `osc` config, validated. Any read/parse/shape
 * failure yields the all-off defaults — a broken profile never spontaneously
 * starts writing escapes.
 */
export function readOscConfig(cwd: string): OscConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_CONFIG;
  const raw = (profile as unknown as { osc?: unknown }).osc;
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(OSC_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw as RawOsc);
}

/** True when every toggle is off — the extension can skip all wiring. */
export function allDisabled(config: OscConfig): boolean {
  return !config.hyperlinks && !config.marks && !config.progress;
}
