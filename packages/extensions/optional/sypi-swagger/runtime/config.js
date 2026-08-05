export const DEFAULT_SWAGGER_CONFIG = {
  maxBytes: 8 * 1024 * 1024,
  defaultLimit: 50,
  maxLimit: 200,
  maxDepth: 8,
};
function positiveInteger(value, fallback) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
/** Reads only the host-resolved Swagger settings block. */
export function readSwaggerConfig(settings) {
  return {
    maxBytes: positiveInteger(settings?.["maxBytes"], DEFAULT_SWAGGER_CONFIG.maxBytes),
    defaultLimit: positiveInteger(settings?.["defaultLimit"], DEFAULT_SWAGGER_CONFIG.defaultLimit),
    maxLimit: positiveInteger(settings?.["maxLimit"], DEFAULT_SWAGGER_CONFIG.maxLimit),
    maxDepth: positiveInteger(settings?.["maxDepth"], DEFAULT_SWAGGER_CONFIG.maxDepth),
  };
}
