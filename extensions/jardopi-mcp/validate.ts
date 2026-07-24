/**
 * jardopi-mcp/validate — warn-only outputSchema validation for MCP results.
 *
 * When a server declares an `outputSchema` and returns `structuredContent`, it
 * is checked against the schema, but deliberately WARN-ONLY: a mismatch surfaces
 * a note and the result still passes through untouched. An MCP `outputSchema`
 * is plain JSON Schema, which Typebox's `Check` validates directly — no
 * translation needed.
 */
import type { TSchema } from "typebox";
import { Check } from "typebox/value";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Check `structured` against a server-declared `outputSchema`. Returns a
 * short human note describing the drift, or `undefined` when it conforms,
 * there's nothing to check, or the schema itself is unusable.
 */
export function outputSchemaDrift(outputSchema: unknown, structured: unknown): string | undefined {
  if (!isRecord(outputSchema)) return undefined;
  if (structured === undefined) return undefined;
  try {
    if (Check(outputSchema as TSchema, structured)) return undefined;
  } catch {
    return undefined; // unusable schema — warn-only never warns on our own failure
  }
  return "structuredContent did not match the server-declared outputSchema";
}
