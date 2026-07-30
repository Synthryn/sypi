/**
 * sypi-swagger/config — the domain's tunables, read off the active profile's
 * `swagger` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning. The redirect cap is not
 * here: cross-host refusal and hop count are SSRF hardening, not tuning.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface SwaggerConfig {
  /** Byte cap on a fetched spec: larger than huge real specs, small enough to bound memory. */
  maxBytes: number;
  /** list-endpoints page size when the call passes no limit. */
  defaultLimit: number;
  /** Largest list-endpoints page size a call may request. */
  maxLimit: number;
  /** Nesting depth a detail op renders before eliding with a depth note. */
  maxDepth: number;
}

export const DEFAULT_SWAGGER_CONFIG: SwaggerConfig = {
  maxBytes: 8 * 1024 * 1024,
  defaultLimit: 50,
  maxLimit: 200,
  maxDepth: 8,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<SwaggerConfig> = {
  maxBytes: coercePositiveInt,
  defaultLimit: coercePositiveInt,
  maxLimit: coercePositiveInt,
  maxDepth: coercePositiveInt,
};

export function readSwaggerConfig(cwd?: string, projectTrusted = false): SwaggerConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.swagger, COERCERS, DEFAULT_SWAGGER_CONFIG, { scope: "swagger" });
}
