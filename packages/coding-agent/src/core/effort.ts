import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import { existsSync } from "node:fs";
import {
  onProfileChange,
  resolveEffectiveProfile,
  type EffectiveProfileOptions,
} from "./profile.ts";
import { ProfileScopedState } from "./profile-state.ts";
import { readAtomicStateObject } from "./atomic-state.ts";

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
