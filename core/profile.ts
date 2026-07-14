/**
 * jardopi-core/profile — active-profile resolution (P1-P4).
 *
 * Profiles are maximal, one JSON file each, under `jardopi/profiles/`. The
 * active profile name lives in `jardopi/state.json` (last-used wins across
 * restarts; `personal` on first run). A project can pin its own profile via a
 * `.pi/jardopi/profile` file. There is no god-extension: every extension
 * self-reads through this module.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { join } from "node:path";
import { projectOverrideDir, statePath, stateDir } from "./paths.ts";

export interface Profile {
  name: string;
  /** Extension gating: `enabled` acts as a whitelist when present, else `disabled` subtracts. */
  extensions?: { enabled?: string[]; disabled?: string[] };
  /** Permission ruleset name (jardopi/permissions/<name>.jsonl). */
  permissions?: string;
  /** MCP server configs active under this profile. */
  mcp?: Record<string, unknown>;
  /** Prompt preset name. */
  prompt?: string;
  /** Preferred model, e.g. "anthropic/claude-...". */
  model?: string;
  /** TUI theme name applied at session start (jardopi-statusline; default "maple"). */
  theme?: string;
}

export interface JardopiState {
  activeProfile?: string;
  /** Misc cross-session switches (cached versions, flags). */
  cache?: Record<string, unknown>;
}

export const DEFAULT_PROFILE = "personal";

/** Read `jardopi/state.json` (empty state when missing/corrupt). */
export function readState(): JardopiState {
  try {
    const raw = readFileSync(statePath(), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) return parsed as JardopiState;
  } catch {
    // missing or corrupt state falls through to empty
  }
  return {};
}

/** Shallow-merge a patch into `jardopi/state.json`. */
export function writeState(patch: Partial<JardopiState>): JardopiState {
  stateDir("."); // ensure jardopi home exists
  const next = { ...readState(), ...patch };
  writeFileSync(statePath(), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/**
 * Resolve the active profile name: project `.pi/jardopi/profile` override →
 * state.json last-used → "personal".
 */
export function activeProfile(cwd?: string): string {
  if (cwd !== undefined) {
    const override = projectOverrideDir(cwd);
    if (override !== undefined) {
      const pin = join(override, "profile");
      if (existsSync(pin)) {
        const name = readFileSync(pin, "utf8").trim();
        if (name !== "") return name;
      }
    }
  }
  return readState().activeProfile ?? DEFAULT_PROFILE;
}

/** Path of a profile file. */
export function profilePath(name: string): string {
  return join(stateDir("profiles"), `${name}.json`);
}

/** Names of all profile files on disk. */
export function listProfiles(): string[] {
  const dir = stateDir("profiles");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5))
      .toSorted();
  } catch {
    return [];
  }
}

/** Read one profile; undefined when the file is missing or invalid. */
export function readProfile(name: string): Profile | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(profilePath(name), "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      return { name, ...(parsed as Omit<Profile, "name">) };
    }
  } catch {
    // missing or invalid profile
  }
  return undefined;
}

/** Write a profile file. */
export function writeProfile(profile: Profile): void {
  const { name, ...body } = profile;
  writeFileSync(profilePath(name), `${JSON.stringify(body, null, 2)}\n`);
}

/** Is an extension enabled under the active profile? Default: yes. */
export function isEnabled(extension: string, cwd?: string): boolean {
  const profile = readProfile(activeProfile(cwd));
  if (profile?.extensions === undefined) return true;
  const { enabled, disabled } = profile.extensions;
  if (enabled !== undefined) return enabled.includes(extension);
  if (disabled !== undefined) return !disabled.includes(extension);
  return true;
}

/** Permission ruleset name for a profile (default ruleset when unset). */
export function rulesetFor(profile: Profile | undefined): string {
  return profile?.permissions ?? "default";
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

/**
 * Subscribe to profile switches. In-process switches fire synchronously;
 * external writes to state.json are picked up via fs.watch. Returns an
 * unsubscribe function.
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
      watcher.unref();
    } catch {
      // state.json may not exist yet; in-process notifications still work
    }
  }
  return () => {
    listeners.delete(listener);
  };
}
