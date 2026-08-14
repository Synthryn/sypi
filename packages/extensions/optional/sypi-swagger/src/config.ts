export interface SwaggerConfig {
  readonly maxBytes: number;
  readonly defaultLimit: number;
  readonly maxLimit: number;
  readonly maxDepth: number;
}

export const DEFAULT_SWAGGER_CONFIG: SwaggerConfig = {
  maxBytes: 8 * 1024 * 1024,
  defaultLimit: 50,
  maxLimit: 200,
  maxDepth: 8,
};

export const MAX_SWAGGER_BYTES = 20 * 1024 * 1024;
export const MAX_SWAGGER_LIMIT = 200;
export const MAX_SWAGGER_DEPTH = 32;

function boundedPositiveInteger(value: unknown, fallback: number, maximum: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? Math.min(value, maximum)
    : fallback;
}

/** Reads only the host-resolved Swagger settings block. */
export function readSwaggerConfig(
  settings: Readonly<Record<string, unknown>> | undefined,
): SwaggerConfig {
  const maxLimit = boundedPositiveInteger(
    settings?.["maxLimit"],
    DEFAULT_SWAGGER_CONFIG.maxLimit,
    MAX_SWAGGER_LIMIT,
  );
  return {
    maxBytes: boundedPositiveInteger(
      settings?.["maxBytes"],
      DEFAULT_SWAGGER_CONFIG.maxBytes,
      MAX_SWAGGER_BYTES,
    ),
    defaultLimit: Math.min(
      boundedPositiveInteger(
        settings?.["defaultLimit"],
        DEFAULT_SWAGGER_CONFIG.defaultLimit,
        maxLimit,
      ),
      maxLimit,
    ),
    maxLimit,
    maxDepth: boundedPositiveInteger(
      settings?.["maxDepth"],
      DEFAULT_SWAGGER_CONFIG.maxDepth,
      MAX_SWAGGER_DEPTH,
    ),
  };
}
