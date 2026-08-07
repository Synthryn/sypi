var __rewriteRelativeImportExtension =
  (this && this.__rewriteRelativeImportExtension) ||
  function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
      return path.replace(
        /\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i,
        function (m, tsx, d, ext, cm) {
          return tsx
            ? preserveJsx
              ? ".jsx"
              : ".js"
            : d && (!ext || !cm)
              ? m
              : d + ext + "." + cm.toLowerCase() + "js";
        },
      );
    }
    return path;
  };
/**
 * sypi-memory/config — live memory settings through the host's effective
 * scoped-settings seam (`ctx.readScopedSettings`), which resolves the active
 * global profile plus the trusted project layer exactly as the legacy
 * `readProfileBlock` reader did.
 */
import { BGE_SMALL_DIM } from "./embed.js";
/** Default peer module for the opt-in local embedder. */
export const DEFAULT_LOCAL_EMBEDDER_MODULE = "sypi-local-embedder";
/** Conservative resident-footprint estimate for a small local embedder. */
export const DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES = 256 * 1024 * 1024;
function memoryProfileBlock(settings) {
  const block = settings.readScopedSettings("memory");
  return block === undefined ? undefined : block;
}
/** Resolve live memory toggles through the trusted effective profile. */
export function resolveMemoryRuntimeSettings(settings) {
  const memory = memoryProfileBlock(settings);
  return {
    reSearch: memory?.["reSearch"] === true,
    autoCapture: memory?.["autoCapture"] === true,
    dream: memory?.["dream"] === true,
  };
}
/** Resolve the opt-in local embedder through the trusted effective profile. */
export function localEmbedderOptions(settings) {
  const raw = memoryProfileBlock(settings)?.["localEmbedder"];
  if (raw === undefined || raw === false) return undefined;
  let moduleSpec = DEFAULT_LOCAL_EMBEDDER_MODULE;
  let footprintBytes = DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES;
  if (typeof raw === "object" && raw !== null) {
    const config = raw;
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
  return {
    load: async () => import(__rewriteRelativeImportExtension(moduleSpec)),
    footprintBytes,
    expectedDim: BGE_SMALL_DIM,
  };
}
