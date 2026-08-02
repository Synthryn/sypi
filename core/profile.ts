/**
 * Public profile compatibility facade. Profile schema and storage stay split
 * behind this stable import surface.
 */
import { existsSync, watch, type FSWatcher } from "node:fs";
import { type Profile, type ToggleGate } from "@synthryn/sypi-coding-agent";
import { statePath, stateDir } from "./paths.ts";
import {
  activeProfile,
  profilePath,
  resetProfileStore,
  resolveProfile,
  writeState,
} from "./profile-store.ts";

export { PROFILE_FIELDS, STRICT_FIELDS, type ToggleGate } from "@synthryn/sypi-coding-agent";
export {
  readExtConfig,
  resetExtConfigWarnings,
  type ConfigCoercer,
  type ConfigCoercers,
  type ReadExtConfigOptions,
} from "@synthryn/sypi-coding-agent";
export {
  asNode,
  blockProperties,
  describeProfileDiagnostic,
  isPlainObject,
  PROFILE_DOC_SCHEMA,
  PROFILE_SCHEMA_URL,
  profileDiagnostics,
  type Profile,
  type ProfileDiagnostic,
  type ProfileIssue,
  type ProfileLayer,
  type ProfileReport,
  type SchemaNode,
} from "@synthryn/sypi-coding-agent";
export {
  blockDescription,
  getProfileField,
  profileFieldCatalog,
  setProfileField,
  type ProfileField,
  type ProfileFieldKind,
} from "@synthryn/sypi-coding-agent";
export * from "./profile-store.ts";

/** Does a gate allow a name? Default (no gate / empty gate): yes. */
export function gateAllows(gate: ToggleGate | undefined, name: string): boolean {
  if (gate === undefined) return true;
  if (gate.enabled !== undefined) return gate.enabled.includes(name);
  if (gate.disabled !== undefined) return !gate.disabled.includes(name);
  return true;
}

/**
 * Return a gate with `name` explicitly turned on or off, preserving the gate's
 * mode: a whitelist gate edits `enabled`, otherwise `disabled` is edited.
 */
export function setGateEntry(
  gate: ToggleGate | undefined,
  name: string,
  enabled: boolean,
): ToggleGate {
  if (gate?.enabled !== undefined) {
    const next = enabled
      ? [...new Set([...gate.enabled, name])].toSorted()
      : gate.enabled.filter((entry) => entry !== name);
    return { ...gate, enabled: next };
  }
  const disabled = new Set(gate?.disabled ?? []);
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  return { ...gate, disabled: [...disabled].toSorted() };
}

/** Is an extension enabled under the resolved profile? Default: yes. */
export function isEnabled(extension: string, cwd?: string, trusted = false): boolean {
  return gateAllows(resolveProfile(cwd, trusted)?.extensions, extension);
}

/** Permission ruleset name for a profile (the loose `personal` ruleset when unset). */
export function rulesetFor(profile: Profile | undefined): string {
  return profile?.permissions ?? "personal";
}

/** Whether input filler-compress is on for a profile (sypi-inclean; default ON — off only when explicitly false). */
export function incleanFillerEnabled(profile: Profile | undefined): boolean {
  return profile?.inclean?.filler !== false;
}

/** Whether memory auto-capture is on for a profile (sypi-memory; default OFF). */
export function memoryAutoCaptureEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.autoCapture === true;
}

/** Whether memory dream consolidation is on for a profile (sypi-memory; default OFF). */
export function memoryDreamEnabled(profile: Profile | undefined): boolean {
  return profile?.memory?.dream === true;
}

/** Whether the terse-prose style rule is in the prompt (default ON — off only when explicitly false). */
export function terseOutputEnabled(profile: Profile | undefined): boolean {
  return profile?.style?.terseOutput !== false;
}

/** Whether the smallest-change style rule is in the prompt (default ON — off only when explicitly false). */
export function minimalSolutionEnabled(profile: Profile | undefined): boolean {
  return profile?.style?.minimalSolution !== false;
}

/** The profile's raw animation level, for `motionLevel` to coerce (env still wins). */
export function motionSetting(profile: Profile | undefined): string | undefined {
  return profile?.ui?.motion;
}

/** The profile's raw transcript density, for `densityLevel` to coerce (env still wins). */
export function densitySetting(profile: Profile | undefined): string | undefined {
  return profile?.ui?.density;
}

/** How far esc's abort reaches; anything but an explicit "foreground" is session-wide. */
export function abortReachSetting(profile: Profile | undefined): "session" | "foreground" {
  return profile?.ui?.abortReach === "foreground" ? "foreground" : "session";
}

/** Switch the active profile (validates the profile file exists). */
export function setActiveProfile(name: string): void {
  if (!existsSync(profilePath(name))) {
    throw new Error(`profile "${name}" does not exist at ${profilePath(name)}`);
  }
  writeState({ activeProfile: name });
  notifyProfileChange(name);
}

type ProfileListener = (name: string) => void;
const listeners = new Set<ProfileListener>();
let watcher: FSWatcher | undefined;
let lastSeen: string | undefined;

function notifyProfileChange(name: string): void {
  if (name === lastSeen) return;
  lastSeen = name;
  for (const listener of listeners) listener(name);
}

/** Close and drop the state.json watcher; in-process notifications still work. */
function stopWatching(): void {
  try {
    watcher?.close();
  } catch {
    // closing an already-broken watcher is best-effort
  }
  watcher = undefined;
}

/** Tear down the watcher, listeners, and cached state/name (tests). */
export function resetProfileWatch(): void {
  stopWatching();
  listeners.clear();
  lastSeen = undefined;
  resetProfileStore();
}

/** The live state.json watcher, if armed (tests). */
export function currentProfileWatcher(): FSWatcher | undefined {
  return watcher;
}

/**
 * Subscribe to profile switches: in-process fires synchronously, external
 * writes are picked up via fs.watch. Returns an unsubscribe function.
 */
export function onProfileChange(listener: ProfileListener): () => void {
  listeners.add(listener);
  lastSeen ??= activeProfile();
  if (watcher === undefined) {
    stateDir(".");
    try {
      watcher = watch(statePath(), () => {
        notifyProfileChange(activeProfile());
      });
      // A watch error (state.json replaced/removed on some platforms) would
      // throw uncaught without this listener; drop the watcher and degrade to
      // in-process notifications instead of crashing. A later subscribe re-arms.
      watcher.on("error", stopWatching);
      watcher.unref();
    } catch {
      // state.json may not exist yet; in-process notifications still work
    }
  }
  return () => {
    listeners.delete(listener);
  };
}
