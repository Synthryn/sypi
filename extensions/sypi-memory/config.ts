import {
  memoryAutoCaptureEnabled,
  memoryDreamEnabled,
  resolveProfile,
} from "../../core/profile.ts";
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

/** Resolve live memory toggles through the trusted effective profile. */
export function resolveMemoryRuntimeSettings(
  cwd: string,
  projectTrusted = false,
): MemoryRuntimeSettings {
  const profile = resolveProfile(cwd, projectTrusted);
  return {
    reSearch: profile?.memory?.reSearch ?? false,
    autoCapture: memoryAutoCaptureEnabled(profile),
    dream: memoryDreamEnabled(profile),
  };
}

/** Resolve the opt-in local embedder through the trusted effective profile. */
export function localEmbedderOptions(
  cwd?: string,
  projectTrusted = false,
): LocalEmbedderOptions | undefined {
  const memory: unknown = resolveProfile(cwd, projectTrusted)?.memory;
  if (typeof memory !== "object" || memory === null) return undefined;
  const raw = (memory as { localEmbedder?: unknown }).localEmbedder;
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
