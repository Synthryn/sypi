/**
 * sypi-ast-edit/config — the domain's tunables, read off the active profile's
 * `astEdit` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface AstEditConfig {
  /** Per-run `sg` timeout (ms) — a safety cap, not a perf expectation. */
  sgTimeoutMs: number;
}

export const DEFAULT_AST_EDIT_CONFIG: AstEditConfig = { sgTimeoutMs: 120_000 };

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<AstEditConfig> = { sgTimeoutMs: coercePositiveInt };

export function readAstEditConfig(cwd?: string, projectTrusted = false): AstEditConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.astEdit, COERCERS, DEFAULT_AST_EDIT_CONFIG, { scope: "astEdit" });
}
