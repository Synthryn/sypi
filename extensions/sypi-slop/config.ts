/**
 * sypi-slop/config — the domain's tunables, read off the active profile's
 * `slop` block: absent takes the default silently, present-but-invalid takes
 * the default and fires a one-shot warning.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface SlopConfig {
  /** Ceiling on one git enumeration, in ms. */
  gitTimeoutMs: number;
  /**
   * Absurd-expansion guard: files one directory `paths` entry may expand to.
   * A repo-wide scan has no such cap — only explicit directory expansion does,
   * since a huge tree handed in by mistake shouldn't silently balloon the scan.
   */
  maxDirExpansionFiles: number;
}

export const DEFAULT_SLOP_CONFIG: SlopConfig = {
  gitTimeoutMs: 5_000,
  maxDirExpansionFiles: 2_000,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<SlopConfig> = {
  gitTimeoutMs: coercePositiveInt,
  maxDirExpansionFiles: coercePositiveInt,
};

export function readSlopConfig(cwd: string, projectTrusted = false): SlopConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.slop, COERCERS, DEFAULT_SLOP_CONFIG, { scope: "slop" });
}
