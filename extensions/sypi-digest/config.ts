/**
 * sypi-digest/config — the domain's tunables, read off the active profile's
 * `digest` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning.
 */
import {
  activeProfile,
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  readProfile,
} from "../../core/profile.ts";

export interface DigestConfig {
  /** Ceiling on one git query, in ms. */
  gitTimeoutMs: number;
  /** Commits the recap lists before folding the rest into a count. */
  maxShown: number;
  /** Characters of a commit subject shown before truncation. */
  subjectMax: number;
}

export const DEFAULT_DIGEST_CONFIG: DigestConfig = {
  gitTimeoutMs: 2_000,
  maxShown: 10,
  subjectMax: 72,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<DigestConfig> = {
  gitTimeoutMs: coercePositiveInt,
  maxShown: coercePositiveInt,
  subjectMax: coercePositiveInt,
};

export function readDigestConfig(cwd: string): DigestConfig {
  const profile = readProfile(activeProfile(cwd));
  return readExtConfig(profile?.digest, COERCERS, DEFAULT_DIGEST_CONFIG, { scope: "digest" });
}
