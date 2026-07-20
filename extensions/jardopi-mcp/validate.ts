/**
 * jardopi-mcp/validate — warn-only outputSchema validation for MCP results (T-255).
 *
 * Pi's convention (CLAUDE.md §2) is to validate external I/O with Typebox. This
 * extends that law to MCP tool OUTPUTS: when a server declares an `outputSchema`
 * and returns `structuredContent`, the content is checked against the schema.
 *
 * Deliberately WARN-ONLY. A slightly-misconfigured but working server must never
 * have its result rejected or dropped over a schema nit — the value of the result
 * outweighs strict conformance — so a mismatch surfaces one note and the result
 * passes through untouched. An MCP `outputSchema` is plain JSON Schema, which
 * Typebox's `Check` validates directly (verified: type/required/property checks
 * all hold), so no schema translation is needed. Zero-LLM, deterministic, bounded.
 */
import type { TSchema } from "typebox";
import { Check } from "typebox/value";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Check `structured` against a server-declared `outputSchema`. Returns a short
 * human note describing the drift, or `undefined` when it conforms (or when there
 * is nothing to check).
 *
 * Conservative on our own limits: a missing schema, absent structured content, or
 * a schema so malformed that `Check` throws all read as "nothing to warn about" —
 * validation never invents a warning it can't stand behind, and never throws.
 */
export function outputSchemaDrift(outputSchema: unknown, structured: unknown): string | undefined {
  if (!isRecord(outputSchema)) return undefined;
  if (structured === undefined) return undefined;
  try {
    // An MCP outputSchema is JSON Schema; treat it as the Typebox schema to check
    // against, the same reuse `asSchema` makes for inputSchema on the model surface.
    if (Check(outputSchema as TSchema, structured)) return undefined;
  } catch {
    return undefined; // unusable schema — warn-only never warns on our own failure
  }
  return "structuredContent did not match the server-declared outputSchema";
}
