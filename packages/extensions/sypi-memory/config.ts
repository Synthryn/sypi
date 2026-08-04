/**
 * sypi-memory/config — live memory settings through the host's effective
 * scoped-settings seam (`ctx.readScopedSettings`), which resolves the active
 * global profile plus the trusted project layer exactly as the legacy
 * `readProfileBlock` reader did.
 */
import { BGE_SMALL_DIM, type LocalEmbedderOptions } from "./embed.ts";

/** Default peer module for the opt-in local embedder. */
export const DEFAULT_LOCAL_EMBEDDER_MODULE = "sypi-local-embedder";
/** Conservative resident-footprint estimate for a small local embedder. */
export const DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES = 256 * 1024 * 1024;

export interface MemoryRuntimeSettings {
  readonly reSearch: boolean;
  readonly autoCapture: boolean;
  readonly dream: boolean;
}

/** The host seam the config reads: one effective settings block by name. */
export interface MemorySettings {
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

function memoryProfileBlock(settings: MemorySettings): Record<string, unknown> | undefined {
  const block = settings.readScopedSettings("memory");
  return block === undefined ? undefined : block;
}

/** Resolve live memory toggles through the trusted effective profile. */
export function resolveMemoryRuntimeSettings(settings: MemorySettings): MemoryRuntimeSettings {
  const memory = memoryProfileBlock(settings);
  return {
    reSearch: memory?.["reSearch"] === true,
    autoCapture: memory?.["autoCapture"] === true,
    dream: memory?.["dream"] === true,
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
