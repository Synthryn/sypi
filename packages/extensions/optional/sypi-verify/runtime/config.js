/**
 * Read the extension's tunables from the host-resolved `verify` settings block.
 * The value is narrowed to `unknown`, validated against a local Typebox schema,
 * and anything missing or malformed falls back to the code defaults.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
export const DEFAULT_CONFIG = {
  greenLie: true,
  doneGate: true,
  receipt: true,
  testOnNonzero: true,
  testOnNonzeroMode: "every-dirty-turn",
  diagnosticsOnEdit: false,
  citations: true,
  night: { start: 22, end: 7 },
  gateTimeoutMs: 120_000,
  rateLimitMs: 60_000,
  debounceMs: 8_000,
};
const NIGHT_SCHEMA = Type.Object({
  start: Type.Number(),
  end: Type.Number(),
});
const VERIFY_SCHEMA = Type.Object({
  greenLie: Type.Optional(Type.Boolean()),
  doneGate: Type.Optional(Type.Boolean()),
  receipt: Type.Optional(Type.Boolean()),
  testOnNonzero: Type.Optional(Type.Boolean()),
  testOnNonzeroMode: Type.Optional(
    Type.Union([Type.Literal("every-dirty-turn"), Type.Literal("done-claim")]),
  ),
  diagnosticsOnEdit: Type.Optional(Type.Boolean()),
  citations: Type.Optional(Type.Boolean()),
  night: Type.Optional(Type.Union([NIGHT_SCHEMA, Type.Literal(false)])),
  gateTimeoutMs: Type.Optional(Type.Number()),
  rateLimitMs: Type.Optional(Type.Number()),
  debounceMs: Type.Optional(Type.Number()),
});
export function resolveConfig(raw) {
  if (raw === undefined) return DEFAULT_CONFIG;
  return {
    greenLie: raw.greenLie ?? DEFAULT_CONFIG.greenLie,
    doneGate: raw.doneGate ?? DEFAULT_CONFIG.doneGate,
    receipt: raw.receipt ?? DEFAULT_CONFIG.receipt,
    testOnNonzero: raw.testOnNonzero ?? DEFAULT_CONFIG.testOnNonzero,
    testOnNonzeroMode: raw.testOnNonzeroMode ?? DEFAULT_CONFIG.testOnNonzeroMode,
    diagnosticsOnEdit: raw.diagnosticsOnEdit ?? DEFAULT_CONFIG.diagnosticsOnEdit,
    citations: raw.citations ?? DEFAULT_CONFIG.citations,
    night: raw.night ?? DEFAULT_CONFIG.night,
    gateTimeoutMs: raw.gateTimeoutMs ?? DEFAULT_CONFIG.gateTimeoutMs,
    rateLimitMs: raw.rateLimitMs ?? DEFAULT_CONFIG.rateLimitMs,
    debounceMs: raw.debounceMs ?? DEFAULT_CONFIG.debounceMs,
  };
}
/**
 * Read the active host-resolved `verify` config. Any absent or malformed value
 * yields the defaults, so a broken settings block never disarms verification.
 */
export function readVerifyConfig(ctx) {
  const raw = ctx?.readScopedSettings("verify");
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(VERIFY_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw);
}
