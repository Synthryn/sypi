import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  onProfileChange,
  resolveEffectiveProfile,
  type EffectiveProfileOptions,
} from "./profile.ts";
import { ProfileScopedState } from "./profile-state.ts";
import { readAtomicStateObject, updateAtomicStateObject } from "./atomic-state.ts";

export const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly ThinkingLevel[];

export interface EffortTarget {
  setThinkingLevel(level: ThinkingLevel): void;
}

function decodeThinkingLevel(value: unknown): ThinkingLevel | undefined {
  return typeof value === "string" && THINKING_LEVELS.includes(value as ThinkingLevel)
    ? (value as ThinkingLevel)
    : undefined;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObjectLoose(path: string): Record<string, unknown> | undefined {
  try {
    const raw = readAtomicStateObject(path);
    return isJsonObject(raw) ? raw : undefined;
  } catch {
    // absent, unreadable, or malformed legacy file — nothing to copy
    return undefined;
  }
}

/** state.json cache flag marking the one-time models.json → effort.json migration done. */
const MODELS_MIGRATION_FLAG = "effortMigratedFromModels";

/**
 * One-time, best-effort carry-over from the retired sypi-models /effort: copy
 * any per-profile `effort` from the legacy `models.json` into the flat
 * `effort.json` map. Guarded by a state.json cache flag so it runs at most
 * once (idempotent) and never clobbers an already-saved level. The flat map is
 * EffortPreferences' migration source, so this must run before any
 * EffortPreferences is constructed (startup migrations do).
 */
export function migrateEffortFromModels(agentDir: string): void {
  const stateFile = join(agentDir, "state.json");
  const state = readJsonObjectLoose(stateFile);
  const cache = state === undefined || !isJsonObject(state["cache"]) ? {} : state["cache"];
  if (cache[MODELS_MIGRATION_FLAG] === true) return;

  const effortFile = join(agentDir, "effort.json");
  const efforts = { ...readJsonObjectLoose(effortFile) };
  let changed = false;
  const models = readJsonObjectLoose(join(agentDir, "models.json"));
  if (models !== undefined) {
    for (const [profile, prefs] of Object.entries(models)) {
      if (efforts[profile] !== undefined) continue;
      if (!isJsonObject(prefs)) continue;
      const effort = prefs["effort"];
      if (typeof effort === "string" && decodeThinkingLevel(effort) !== undefined) {
        efforts[profile] = effort;
        changed = true;
      }
    }
  }
  if (changed) updateAtomicStateObject(effortFile, () => efforts);
  // A pristine home has nothing to migrate and no state to cache the flag in;
  // creating state.json here would break the first-run deferral invariant.
  if (state === undefined && !changed) return;
  updateAtomicStateObject(stateFile, (raw) => {
    const current = isJsonObject(raw?.["cache"]) ? raw["cache"] : {};
    return { ...raw, cache: { ...current, [MODELS_MIGRATION_FLAG]: true } };
  });
}

/** Validate an externally supplied thinking level without widening its type. */
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return decodeThinkingLevel(value) !== undefined;
}

/**
 * Global profile-keyed thinking preference with trusted profile defaults.
 *
 * A saved choice wins over the effective profile's declared `effort` value.
 * Project profile values are therefore unreachable until project trust is explicit.
 */
export class EffortPreferences {
  readonly #options: EffectiveProfileOptions;
  readonly #state: ProfileScopedState<ThinkingLevel>;

  constructor(options: EffectiveProfileOptions) {
    this.#options = { ...options };
    this.#state = new ProfileScopedState({
      ...options,
      // The extension's legacy flat map already owns effort.json. Keep the
      // profile-state document separate until that extension is retired.
      domain: "effort-preferences",
      decode: decodeThinkingLevel,
    });
    if (existsSync(this.legacyPath)) {
      this.#state.migrateOnce("legacy-effort-json", () => this.readLegacyMap());
    }
  }

  get path(): string {
    return this.#state.path;
  }

  readStored(): ThinkingLevel | undefined {
    return this.#state.read();
  }

  write(level: ThinkingLevel): void {
    this.#state.write(level);
  }

  /** Return saved choice, then validated effective profile default. */
  resolve(): ThinkingLevel | undefined {
    return (
      this.readStored() ??
      decodeThinkingLevel(resolveEffectiveProfile(this.#options).body["effort"])
    );
  }

  /** A CLI, scoped-model, or resumed-session choice wins for this run. */
  resolveFor(explicit: ThinkingLevel | undefined): ThinkingLevel | undefined {
    return explicit ?? this.resolve();
  }

  /** Apply current effective preference when one exists. */
  restore(target: EffortTarget): ThinkingLevel | undefined {
    const level = this.resolve();
    if (level !== undefined) target.setThinkingLevel(level);
    return level;
  }

  /** Re-apply a changed effective profile choice; caller owns lifecycle disposal. */
  onProfileChange(target: EffortTarget): () => void {
    return onProfileChange(this.#options, () => {
      this.restore(target);
    });
  }

  private readLegacyMap(): Readonly<Record<string, unknown>> {
    const raw = readAtomicStateObject(this.legacyPath);
    if (
      raw === undefined ||
      (raw["version"] === 1 &&
        typeof raw["profiles"] === "object" &&
        raw["profiles"] !== null &&
        typeof raw["migrations"] === "object" &&
        raw["migrations"] !== null)
    ) {
      return {};
    }
    return raw;
  }

  private get legacyPath(): string {
    return `${this.#options.agentDir}/effort.json`;
  }
}
