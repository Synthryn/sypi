/**
 * sypi-toolresult/config — the condenser thresholds, read off the active
 * profile's `toolresult` block: absent takes the default silently,
 * present-but-invalid takes the default and fires a one-shot warning.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface ToolresultConfig {
  /** Token size below which a verbose JSON result is left verbatim (few tokens → keep). */
  condenserMinTokens: number;
  /** Token size below which a grep result is shown verbatim (few matches → useful). */
  searchMinTokens: number;
  /** Web output is chattier; only normalize once it's genuinely large. */
  webMinTokens: number;
  /** Rows kept when a big mysql result set is trimmed. */
  mysqlKeepRows: number;
  /** Leading lines kept when non-JSON MCP output is collapsed. */
  mcpHeadLines: number;
  /** Trailing lines kept when non-JSON MCP output is collapsed. */
  mcpTailLines: number;
  /** Hard byte ceiling on one result's text — the safety net under the token thresholds. */
  hardResultBytes: number;
  /** Hard byte ceiling on one result's structured details. */
  hardDetailsBytes: number;
}

export const DEFAULT_TOOLRESULT_CONFIG: ToolresultConfig = {
  condenserMinTokens: 400,
  searchMinTokens: 400,
  webMinTokens: 800,
  mysqlKeepRows: 20,
  mcpHeadLines: 25,
  mcpTailLines: 5,
  hardResultBytes: 131_072,
  hardDetailsBytes: 16_384,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<ToolresultConfig> = {
  condenserMinTokens: coercePositiveInt,
  searchMinTokens: coercePositiveInt,
  webMinTokens: coercePositiveInt,
  mysqlKeepRows: coercePositiveInt,
  mcpHeadLines: coercePositiveInt,
  mcpTailLines: coercePositiveInt,
  hardResultBytes: coercePositiveInt,
  hardDetailsBytes: coercePositiveInt,
};

export function readToolresultConfig(cwd: string, projectTrusted = false): ToolresultConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.toolresult, COERCERS, DEFAULT_TOOLRESULT_CONFIG, {
    scope: "toolresult",
  });
}
