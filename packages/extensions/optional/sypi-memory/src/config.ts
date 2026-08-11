/**
 * sypi-memory/config — live memory settings through the host's effective
 * scoped-settings seam (`ctx.readScopedSettings`), which resolves the active
 * global profile plus the trusted project layer exactly as the legacy
 * `readProfileBlock` reader did.
 */
import { BGE_SMALL_DIM, type LocalEmbedderOptions } from "./embed.ts";
import { HYBRID_FLOOR } from "./score.ts";

/** Default peer module for the opt-in local embedder. */
export const DEFAULT_LOCAL_EMBEDDER_MODULE = "sypi-local-embedder";
/** Conservative resident-footprint estimate for a small local embedder. */
export const DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES = 256 * 1024 * 1024;

export const MEMORY_AGGRESSIVENESS_VALUES = ["low", "default", "high", "max"] as const;

export type MemoryAggressiveness = (typeof MEMORY_AGGRESSIVENESS_VALUES)[number];

interface MemoryPolicyDefaults {
  readonly retrieveK: number;
  readonly injectionFloor: number;
  readonly candidatePool: number;
  readonly reSearch: boolean;
  readonly autoCapture: boolean;
  readonly dream: boolean;
  readonly dreamMinHours: number;
  readonly dreamMinSessions: number;
}

export const MEMORY_POLICY_DEFAULTS: Readonly<Record<MemoryAggressiveness, MemoryPolicyDefaults>> =
  {
    low: {
      retrieveK: 1,
      injectionFloor: 0.5,
      candidatePool: 12,
      reSearch: false,
      autoCapture: false,
      dream: false,
      dreamMinHours: 4,
      dreamMinSessions: 3,
    },
    default: {
      retrieveK: 3,
      injectionFloor: HYBRID_FLOOR,
      candidatePool: 24,
      reSearch: false,
      autoCapture: false,
      dream: false,
      dreamMinHours: 4,
      dreamMinSessions: 3,
    },
    high: {
      retrieveK: 5,
      injectionFloor: 0.25,
      candidatePool: 32,
      reSearch: true,
      autoCapture: true,
      dream: true,
      dreamMinHours: 4,
      dreamMinSessions: 3,
    },
    max: {
      retrieveK: 8,
      injectionFloor: 0.15,
      candidatePool: 48,
      reSearch: true,
      autoCapture: true,
      dream: true,
      dreamMinHours: 1,
      dreamMinSessions: 1,
    },
  };

export interface MemoryRuntimeSettings {
  readonly aggressiveness: MemoryAggressiveness;
  readonly retrieveK: number;
  readonly injectionFloor: number;
  readonly candidatePool: number;
  readonly reSearch: boolean;
  readonly autoCapture: boolean;
  readonly dream: boolean;
  readonly dreamMinHours: number;
  readonly dreamMinSessions: number;
}

/** The host seam the config reads: one effective settings block by name. */
export interface MemorySettings {
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

function memoryProfileBlock(settings: MemorySettings): Record<string, unknown> | undefined {
  const block = settings.readScopedSettings("memory");
  return block === undefined ? undefined : block;
}

function isMemoryAggressiveness(value: unknown): value is MemoryAggressiveness {
  return (
    typeof value === "string" && (MEMORY_AGGRESSIVENESS_VALUES as readonly string[]).includes(value)
  );
}

function booleanSetting(
  block: Record<string, unknown> | undefined,
  key: string,
): boolean | undefined {
  const value = block?.[key];
  return typeof value === "boolean" ? value : undefined;
}

/** Resolve the live memory policy through the trusted effective profile. */
export function resolveMemoryRuntimeSettings(settings: MemorySettings): MemoryRuntimeSettings {
  const memory = memoryProfileBlock(settings);
  const aggressiveness = isMemoryAggressiveness(memory?.["aggressiveness"])
    ? memory["aggressiveness"]
    : "default";
  const defaults = MEMORY_POLICY_DEFAULTS[aggressiveness];
  return {
    aggressiveness,
    retrieveK: defaults.retrieveK,
    injectionFloor: defaults.injectionFloor,
    candidatePool: defaults.candidatePool,
    reSearch: booleanSetting(memory, "reSearch") ?? defaults.reSearch,
    autoCapture: booleanSetting(memory, "autoCapture") ?? defaults.autoCapture,
    dream: booleanSetting(memory, "dream") ?? defaults.dream,
    dreamMinHours: defaults.dreamMinHours,
    dreamMinSessions: defaults.dreamMinSessions,
  };
}

/** Resolve the opt-in local embedder through the trusted effective profile. */
export function localEmbedderOptions(settings: MemorySettings): LocalEmbedderOptions | undefined {
  const raw = memoryProfileBlock(settings)?.["localEmbedder"];
  if (raw === undefined || raw === false) return undefined;
  let moduleSpec = DEFAULT_LOCAL_EMBEDDER_MODULE;
  let footprintBytes = DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES;
  if (typeof raw === "object" && raw !== null) {
    const config = raw as { module?: unknown; footprintMb?: unknown };
    if (typeof config.module === "string" && config.module !== "") moduleSpec = config.module;
    if (
      typeof config.footprintMb === "number" &&
      Number.isFinite(config.footprintMb) &&
      config.footprintMb > 0
    ) {
      footprintBytes = config.footprintMb * 1024 * 1024;
    }
  } else if (raw !== true) {
    return undefined;
  }
  return { load: async () => import(moduleSpec), footprintBytes, expectedDim: BGE_SMALL_DIM };
}
